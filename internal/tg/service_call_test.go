package tg

import (
	"context"
	"encoding/json"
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
			name:      "an incoming call that was answered",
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
			// Hung up with no talk time on the receiving side: the person
			// declined it. Without a word of its own this used to read as a
			// call that happened.
			name:      "a call the person declined",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "in",
			reason:    "declined",
			kind:      "callended",
		},
		{
			name:      "a call the person placed and cancelled",
			out:       true,
			action:    &tg.MessageActionPhoneCall{CallID: 7, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "out",
			reason:    "cancelled",
			kind:      "callended",
		},
		{
			// The same hangup after two minutes of talking is an ordinary
			// answered call, not a declined one.
			name:      "a call that ended by hangup after talking",
			action:    &tg.MessageActionPhoneCall{CallID: 7, Duration: 120, Reason: &tg.PhoneCallDiscardReasonHangup{}},
			direction: "in",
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
			applied, err := m.st.ApplyRefillIfCurrent(m.st.CollectRefillEpoch(), func(write func(store.Message) error) error {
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
	rows, err := m.historyPage(t.Context(), rpc, key, 0, 50, func() bool { return true })
	var info MediaInfo
	if err != nil || len(rows) != 1 || json.Unmarshal([]byte(rows[0].MediaJSON), &info) != nil ||
		info.Name != "callended" || info.Duration != 75 {
		t.Fatalf("history refill did not enrich live call: %+v, %+v, %v", rows, info, err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, started); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-events:
		data, _ := event.Data.(map[string]any)
		row, ok := data["message"].(store.Message)
		if event.Type != "message" || !ok || row.MediaJSON != rows[0].MediaJSON {
			t.Fatalf("late live update published stale call: %+v", event)
		}
	default:
		t.Fatal("late live update did not publish the accepted row")
	}
}

type callHistoryFixture struct{ message tg.MessageClass }

func (r callHistoryFixture) MessagesGetHistory(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	return &tg.MessagesMessages{Messages: []tg.MessageClass{r.message}}, nil
}
