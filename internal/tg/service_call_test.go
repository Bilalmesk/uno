package tg

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A phone-call service message carries the only facts a call has: which way it
// went, whether it was picked up, why it ended and whether it was video. These
// pin the cache row to keep them, because a card that only says "a call
// happened" says nothing.
func TestServiceForCacheKeepsCallFacts(t *testing.T) {
	cases := []struct {
		name      string
		out       bool
		action    *tg.MessageActionPhoneCall
		direction string
		reason    string
		duration  int
		video     bool
		kind      string
	}{
		{
			name:      "an incoming call with no reason or duration",
			action:    &tg.MessageActionPhoneCall{CallID: 7},
			direction: "in",
			kind:      "callstarted",
		},
		{
			name:      "an outgoing call that ended",
			out:       true,
			action:    &tg.MessageActionPhoneCall{CallID: 7, Duration: 125},
			direction: "out",
			duration:  125,
			kind:      "callended",
		},
		{
			name:      "a call nobody picked up",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonMissed{}},
			direction: "in",
			reason:    "missed",
			kind:      "callended",
		},
		{
			name:      "a call the other side was on",
			out:       true,
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonBusy{}},
			direction: "out",
			reason:    "busy",
			kind:      "callended",
		},
		{
			name:      "a call the line dropped",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonDisconnect{}},
			direction: "in",
			reason:    "disconnected",
			kind:      "callended",
		},
		{
			name:      "a video call",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Video: true, Duration: 40},
			direction: "in",
			duration:  40,
			video:     true,
			kind:      "callended",
		},
		{
			name:      "an incoming hangup with optional duration absent",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "in",
			reason:    "ended",
			kind:      "callended",
		},
		{
			name: "an outgoing hangup with duration explicitly zero",
			out:  true,
			action: func() *tg.MessageActionPhoneCall {
				call := &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonHangup{}}
				call.SetDuration(0)
				return call
			}(),
			direction: "out",
			reason:    "ended",
			kind:      "callended",
		},
		{
			name:      "a call that ended by hangup after talking",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Duration: 120, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "in",
			reason:    "ended",
			duration:  120,
			kind:      "callended",
		},
		{
			name:      "a call moved into a group call",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonMigrateConferenceCall{Slug: "chat"}},
			direction: "in",
			reason:    "migrated",
			kind:      "callended",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			row := serviceForCache("user:9", &tg.MessageService{
				ID:     88,
				Date:   1,
				Out:    tc.out,
				Action: tc.action,
			})
			if row.MediaKind != "service" {
				t.Fatalf("media kind = %q, want service", row.MediaKind)
			}
			var info MediaInfo
			if err := json.Unmarshal([]byte(row.MediaJSON), &info); err != nil {
				t.Fatalf("decode media json: %v", err)
			}
			if info.Name != tc.kind {
				t.Errorf("name = %q, want %q", info.Name, tc.kind)
			}
			if info.CallDirection != tc.direction {
				t.Errorf("call direction = %q, want %q", info.CallDirection, tc.direction)
			}
			if info.CallReason != tc.reason {
				t.Errorf("call reason = %q, want %q", info.CallReason, tc.reason)
			}
			if info.Duration != tc.duration {
				t.Errorf("duration = %d, want %d", info.Duration, tc.duration)
			}
			if info.Video != tc.video {
				t.Errorf("video = %v, want %v", info.Video, tc.video)
			}
		})
	}
}

func TestDialogRefillCachesLatestPhoneCall(t *testing.T) {
	for _, name := range []string{"full", "slice"} {
		t.Run(name, func(t *testing.T) {
			m := dialogPageManager(t)
			peer := &tg.PeerUser{UserID: 9}
			const key = "user:9"
			dialogs := []tg.DialogClass{&tg.Dialog{Peer: peer, TopMessage: 9}}
			messages := []tg.MessageClass{
				&tg.MessageService{ID: 9, PeerID: peer, Date: 200, Action: &tg.MessageActionPhoneCall{
					CallID: 1, Video: true, Reason: &tg.PhoneCallDiscardReasonMissed{},
				}},
				&tg.Message{ID: 8, PeerID: peer, Date: 100, Message: "older text"},
			}
			var page tg.MessagesDialogsClass = &tg.MessagesDialogs{Dialogs: dialogs, Messages: messages}
			if name == "slice" {
				page = &tg.MessagesDialogsSlice{Dialogs: dialogs, Messages: messages}
			}
			applied, err := m.st.ApplyRefillIfCurrent(m.st.CollectRefillEpoch(), func(write func(store.Message) error, _ func() error) error {
				return m.cacheDialogsPageUsing(page, write)
			})
			if !applied || err != nil {
				t.Fatalf("dialog refill: applied=%v, error=%v", applied, err)
			}
			rows, err := m.st.Dialogs()
			if err != nil || len(rows) != 1 || rows[0].PeerKey != key || rows[0].TopMessage != 9 || rows[0].OrderTS != 200 {
				t.Fatalf("unexpected dialog rows: %+v, %v", rows, err)
			}
			last, err := m.st.GetMessage(key, rows[0].TopMessage)
			var info MediaInfo
			if err != nil || last.MediaKind != "service" || last.Text != "" ||
				json.Unmarshal([]byte(last.MediaJSON), &info) != nil ||
				info.CallDirection != "in" || info.CallReason != "missed" || !info.Video {
				t.Fatalf("cold preview missed the call: %+v, %+v, %v", last, info, err)
			}
		})
	}
}

func TestHistoryRefillEnrichesLivePhoneCall(t *testing.T) {
	m := dialogPageManager(t)
	const key = "user:9"
	if err := m.st.UpsertPeer(store.Peer{Key: key, Kind: store.KindUser, ID: 9, AccessHash: 67}); err != nil {
		t.Fatal(err)
	}
	peer := &tg.PeerUser{UserID: 9}
	started := &tg.MessageService{ID: 10, PeerID: peer, Date: 200, Action: &tg.MessageActionPhoneCall{CallID: 2}}
	if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, started); err != nil {
		t.Fatal(err)
	}
	ended := *started
	ended.Action = &tg.MessageActionPhoneCall{CallID: 2, Duration: 75, Reason: &tg.PhoneCallDiscardReasonHangup{}}
	rpc := callHistoryFixture{message: &ended}
	page, err := m.readMessagePage(t.Context(), rpc, key, 0, 50, func() bool { return true })
	rows := page.Messages
	var info MediaInfo
	if err != nil || len(rows) != 1 || json.Unmarshal([]byte(rows[0].MediaJSON), &info) != nil ||
		info.Name != "callended" || info.CallReason != "ended" || info.Duration != 75 {
		t.Fatalf("history refill did not enrich live call: %+v, %+v, %v", rows, info, err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, started); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-events:
		t.Fatalf("late no-op was published: %+v", event)
	default:
	}
}

func TestLiveCallEnrichmentIsSilentAndPreservesEditTime(t *testing.T) {
	m := dialogPageManager(t)
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	peer := &tg.PeerUser{UserID: 9}
	start := &tg.MessageService{ID: 11, PeerID: peer, Date: 200, Action: &tg.MessageActionPhoneCall{CallID: 2}}
	end := *start
	end.Action = &tg.MessageActionPhoneCall{CallID: 2, Duration: 75, Reason: &tg.PhoneCallDiscardReasonHangup{}}
	for i, svc := range []*tg.MessageService{start, &end, start, &end} {
		if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, svc); err != nil {
			t.Fatal(err)
		}
		select {
		case event := <-events:
			data, _ := event.Data.(map[string]any)
			row, ok := data["message"].(store.Message)
			wantEvent := "service_added"
			if i == 1 {
				wantEvent = "service_updated"
			}
			if i > 1 || event.Type != wantEvent || !ok || row.EditTS != 0 {
				t.Fatalf("call event %d: %+v", i, event)
			}
		default:
			if i <= 1 {
				t.Fatalf("call event %d was lost", i)
			}
		}
	}
}

func TestTimedCallsStayOutOfDialogsHistoryAndLive(t *testing.T) {
	for _, route := range []string{"dialog", "history", "exact", "live"} {
		t.Run(route, func(t *testing.T) {
			m := dialogPageManager(t)
			const key = "user:9"
			peer := &tg.PeerUser{UserID: 9}
			if err := m.st.UpsertPeer(store.Peer{Key: key, Kind: store.KindUser, ID: 9, AccessHash: 67}); err != nil {
				t.Fatal(err)
			}
			events, unsubscribe := m.hub.Subscribe()
			defer unsubscribe()
			old := &tg.MessageService{ID: 10, PeerID: peer, Date: 200, Action: &tg.MessageActionPhoneCall{CallID: 2}}
			if _, err := m.st.InsertServiceMessage(serviceForCache(key, old)); err != nil {
				t.Fatal(err)
			}
			timed := *old
			timed.SetTTLPeriod(30)
			switch route {
			case "dialog":
				page := &tg.MessagesDialogs{
					Dialogs: []tg.DialogClass{&tg.Dialog{Peer: peer, TopMessage: 10}},
					Messages: []tg.MessageClass{&timed,
						&tg.Message{ID: 9, PeerID: peer, Date: 100, Message: "earlier text"}},
				}
				if err := m.cacheDialogsPage(page); err != nil {
					t.Fatal(err)
				}
				rows, err := m.st.Dialogs()
				if err != nil || len(rows) != 1 || rows[0].OrderTS != 100 {
					t.Fatalf("timed call became the dialog preview: %+v, %v", rows, err)
				}
				if row, err := m.st.GetMessage(key, 9); err != nil || row.Text != "earlier text" {
					t.Fatalf("earlier ordinary preview was lost: %+v, %v", row, err)
				}
			case "history":
				if page, err := m.readMessagePage(t.Context(), callHistoryFixture{&timed}, key, 0, 50, func() bool { return true }); err != nil || len(page.Messages) != 0 || page.NextBefore != timed.ID {
					t.Fatalf("timed call in history: %+v, %v", page, err)
				}
			case "exact":
				if rows, err := m.historyAroundPage(t.Context(), callHistoryFixture{&timed}, key, 10, func() bool { return true }); err != nil || len(rows) != 0 {
					t.Fatalf("timed call in linked history: %+v, %v", rows, err)
				}
			case "live":
				if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, &timed); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case event := <-events:
				data, _ := event.Data.(map[string]any)
				if event.Type != "delete" || data["service_only"] != true || data["peer_key"] != key {
					t.Fatalf("timed service was not suppressed in open views: %+v", event)
				}
			default:
				t.Fatal("a timed service previously seen without its timer must be removed from open views")
			}
			if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, old); err != nil {
				t.Fatal(err)
			}
			select {
			case event := <-events:
				t.Fatalf("un-timed replay of a suppressed call was emitted: %+v", event)
			default:
			}
			if row, err := m.st.GetMessage(key, old.ID); !errors.Is(err, sql.ErrNoRows) {
				t.Fatalf("timed call in persistent cache: %+v, %v", row, err)
			}
		})
	}
}

type callHistoryFixture struct{ message tg.MessageClass }

func (r callHistoryFixture) MessagesGetHistory(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	return &tg.MessagesMessages{Messages: []tg.MessageClass{r.message}}, nil
}
