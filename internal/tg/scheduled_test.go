package tg

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type scheduledTextFunc func(context.Context, *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error)

func (f scheduledTextFunc) MessagesSendMessage(ctx context.Context, r *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
	return f(ctx, r)
}

func TestScheduleTextRequiresQueueConfirmation(t *testing.T) {
	draft := ScheduledText{Account: "9", Peer: "user:9", Text: "reminder", ScheduleDate: int(time.Now().Unix()) + 3600, Silent: true}
	for _, mode := range []string{"ok", "weekly", "wrong period", "wrong peer", "wrong date", "wrong text", "wrong nonce", "normal delivery", "account changed", "offline"} {
		t.Run(mode, func(t *testing.T) {
			draft := draft
			if mode == "weekly" || mode == "wrong period" {
				draft.RepeatPeriod = 7 * 86400
			}
			calls := 0
			peer := &tg.InputPeerSelf{}
			rpc := scheduledTextFunc(func(_ context.Context, r *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
				calls++
				if date, ok := r.GetScheduleDate(); !ok || date != draft.ScheduleDate || r.Peer != peer || !r.Silent || r.Message != draft.Text || r.ClearDraft {
					t.Fatalf("incorrect scheduled request: %+v", r)
				}
				msg := &tg.Message{ID: 11, Date: draft.ScheduleDate, Message: r.Message, PeerID: &tg.PeerUser{UserID: 9}}
				if period, ok := r.GetScheduleRepeatPeriod(); period != draft.RepeatPeriod || ok != (period != 0) {
					t.Fatalf("wrong repeat flag: %d %v", period, ok)
				}
				if mode == "weekly" {
					msg.ScheduleRepeatPeriod = r.ScheduleRepeatPeriod
				}
				id := &tg.UpdateMessageID{ID: 11, RandomID: r.RandomID}
				var update tg.UpdateClass = &tg.UpdateNewScheduledMessage{Message: msg}
				switch mode {
				case "wrong peer":
					msg.PeerID = &tg.PeerUser{UserID: 8}
				case "wrong date":
					msg.Date++
				case "wrong text":
					msg.Message = "unrelated"
				case "wrong nonce":
					id.RandomID++
				case "normal delivery":
					update = &tg.UpdateNewMessage{Message: msg}
				case "offline":
					return nil, errors.New("offline")
				}
				return &tg.Updates{Updates: []tg.UpdateClass{id, update}}, nil
			})
			err := submitScheduledText(t.Context(), rpc, draft, peer, func() bool { return calls == 0 || mode != "account changed" })
			if calls != 1 || (err == nil) != (mode == "ok" || mode == "weekly") {
				t.Fatalf("calls=%d error=%v", calls, err)
			}
		})
	}
	for _, period := range []int{-1, 60, 300, 86401, 28 * 86400} {
		invalid := draft
		invalid.RepeatPeriod = period
		if invalid.Valid() {
			t.Fatalf("accepted repeat period %d", period)
		}
	}
	for _, date := range []int{0, -1, int(time.Now().Unix()) + 8, 0x7ffffffe, 0x7fffffff} {
		draft.ScheduleDate = date
		if err := submitScheduledText(t.Context(), nil, draft, &tg.InputPeerSelf{}, func() bool { return true }); err == nil {
			t.Fatalf("accepted date %d", date)
		}
	}
}

type scheduleFixture struct {
	result  tg.MessagesMessagesClass
	err     error
	request *tg.MessagesGetScheduledHistoryRequest
	after   func()
}

func (f *scheduleFixture) MessagesGetScheduledHistory(_ context.Context, req *tg.MessagesGetScheduledHistoryRequest) (tg.MessagesMessagesClass, error) {
	f.request = req
	if f.after != nil {
		f.after()
	}
	return f.result, f.err
}

func TestScheduledReadOnly(t *testing.T) {
	ctx := t.Context()
	m, f := actionFixture(t, true)
	peer := m.scheduledPeer(ctx, f.key, 50)
	if folderPeerKey(peer, 50) != f.key || m.scheduledPeer(ctx, "user:2", 50) != nil || folderPeerKey(m.scheduledPeer(ctx, "user:50", 50), 50) != "user:50" {
		t.Fatal("invalid target")
	}
	if err := m.st.UpsertMessage(store.Message{PeerKey: f.key, MsgID: 12, Text: "delivered"}); err != nil {
		t.Fatal(err)
	}
	rpc := &scheduleFixture{result: &tg.MessagesChannelMessages{Count: 5, Messages: []tg.MessageClass{
		&tg.Message{PeerID: f.state.Peer, ID: 12, Date: 0x7ffffffe, Message: "when online"},
		&tg.Message{PeerID: f.state.Peer, ID: 13, Date: 300, Message: "video", VideoProcessingPending: true},
		&tg.Message{PeerID: f.state.Peer, ID: 14, Date: 200, Message: " first ", ScheduleRepeatPeriod: 86400, Silent: true},
		&tg.MessageEmpty{ID: 15},
	}}}
	got, err := fetchScheduled(ctx, rpc, f.key, peer, func() bool { return true })
	if err != nil || rpc.request.Peer != peer || rpc.request.Hash != 0 || !got.Partial || got.Peer != f.key || len(got.Items) != 3 ||
		got.Items[0].Preview != "first" || !got.Items[0].Repeats || got.Items[0].RepeatPeriod != 86400 || !got.Items[0].Silent ||
		!got.Items[1].Processing || got.Items[1].Preview != "" || got.Items[2].Date != 0x7ffffffe {
		t.Fatalf("%+v %v", got, err)
	}
	rows, err := m.st.Messages(f.key, 0, 10)
	if err != nil || len(rows) != 1 || rows[0].Text != "delivered" || actionRow(t, m).Unread != 2 {
		t.Fatalf("history changed: %+v %v", rows, err)
	}
}

func TestScheduledRejectsStaleOrUnavailable(t *testing.T) {
	peer := &tg.InputPeerUser{UserID: 7, AccessHash: 5}
	for _, mode := range []string{"empty", "incomplete", "wrong-peer", "stale", "cancel-before", "cancel-during", "rpc", "not-modified", "nil"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			current := true
			rpc := &scheduleFixture{result: &tg.MessagesMessages{}}
			switch mode {
			case "incomplete":
				rpc.result = &tg.MessagesMessagesSlice{Count: 5}
			case "wrong-peer":
				rpc.result = &tg.MessagesMessages{Messages: []tg.MessageClass{&tg.Message{PeerID: &tg.PeerUser{UserID: 8}, Date: 45, Message: "wrong"}}}
			case "stale":
				rpc.after = func() { current = false }
			case "cancel-before":
				cancel()
			case "cancel-during":
				rpc.after = cancel
			case "rpc":
				rpc.err = errors.New("internal detail")
			case "not-modified":
				rpc.result = &tg.MessagesMessagesNotModified{}
			case "nil":
				rpc.result = (*tg.MessagesMessages)(nil)
			}
			got, err := fetchScheduled(ctx, rpc, "user:7", peer, func() bool { return current })
			if mode == "empty" || mode == "incomplete" {
				if err != nil || got.Items == nil || len(got.Items) != 0 || got.Partial != (mode == "incomplete") {
					t.Fatalf("empty/partial: %+v %v", got, err)
				}
			} else if !errors.Is(err, ErrScheduledHistory) || got.Items != nil || (mode == "cancel-before" && rpc.request != nil) {
				t.Fatalf("unexpected response: %+v %v", got, err)
			}
		})
	}
}
func TestScheduledPreviewBoundaries(t *testing.T) {
	for _, msg := range []tg.Message{{TTLPeriod: 10}, {Noforwards: true}, {Media: &tg.MessageMediaPhoto{TTLSeconds: 10}}, {Media: &tg.MessageMediaDocument{}}, {Entities: []tg.MessageEntityClass{&tg.MessageEntitySpoiler{}}}} {
		msg.Message = "not for preview"
		if got := scheduledPreview(&msg); got != "" {
			t.Fatal(got)
		}
	}
	if got := scheduledPreview(&tg.Message{Message: strings.Repeat("😀", 182)}); utf8.RuneCountInString(got) != 180 || !strings.HasSuffix(got, "…") {
		t.Fatal(got)
	}
	// A URL in the text makes Telegram attach a web page as the message's
	// media. That is still a text message: its words are the preview, and only
	// the attachment is hidden.
	link := &tg.Message{Message: "read this https://example.com/x", Media: &tg.MessageMediaWebPage{Webpage: &tg.WebPageEmpty{}}}
	if got := scheduledPreview(link); got != "read this https://example.com/x" {
		t.Fatalf("a scheduled link lost its text: %q", got)
	}
}

func TestScheduledKeepsEarliestAndMarksTruncation(t *testing.T) {
	rows := make([]tg.MessageClass, 201)
	for i := range rows {
		rows[i] = &tg.Message{PeerID: &tg.PeerChat{ChatID: 13}, Date: len(rows) - i, ID: i + 1}
	}
	rpc := &scheduleFixture{result: &tg.MessagesMessages{Messages: rows}}
	got, err := fetchScheduled(t.Context(), rpc, "chat:13", &tg.InputPeerChat{ChatID: 13}, func() bool { return true })
	if err != nil || !got.Partial || len(got.Items) != 200 || got.Items[0].Date != 1 || got.Items[199].Date != 200 {
		t.Fatalf("truncation: %d items, partial=%v, err=%v", len(got.Items), got.Partial, err)
	}
}

// A retry of one intent must carry the same nonce as the attempt it repeats. The
// ambiguous case is the one that matters: the queue may already hold the item, so
// a fresh nonce on the retry is a second scheduled message the person never asked
// for.
func TestScheduleTextRetryKeepsOneIntent(t *testing.T) {
	draft := ScheduledText{Account: "9", Peer: "user:9", Text: "reminder", ScheduleDate: int(time.Now().Unix()) + 3600, Nonce: 4242}
	var sent []int64
	attempt := 0
	rpc := scheduledTextFunc(func(_ context.Context, r *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
		attempt++
		sent = append(sent, r.RandomID)
		msg := &tg.Message{ID: 11, Date: draft.ScheduleDate, Message: r.Message, PeerID: &tg.PeerUser{UserID: 9}}
		id := &tg.UpdateMessageID{ID: 11, RandomID: r.RandomID}
		if attempt == 1 {
			// Applied, but the receipt never arrived: no confirmation for this nonce.
			id.RandomID++
		}
		return &tg.Updates{Updates: []tg.UpdateClass{id, &tg.UpdateNewScheduledMessage{Message: msg}}}, nil
	})
	if err := submitScheduledText(context.Background(), rpc, draft, &tg.InputPeerSelf{}, func() bool { return true }); !errors.Is(err, ErrMessageActionUnconfirmed) {
		t.Fatalf("first attempt should be unconfirmed, got %v", err)
	}
	if err := submitScheduledText(context.Background(), rpc, draft, &tg.InputPeerSelf{}, func() bool { return true }); err != nil {
		t.Fatalf("retry of the same intent should confirm: %v", err)
	}
	if len(sent) != 2 || sent[0] != draft.Nonce || sent[1] != draft.Nonce {
		t.Fatalf("one intent must use one nonce across attempts: sent %v, intent nonce %d", sent, draft.Nonce)
	}
}

// A caller that supplies no nonce still gets one, and the retry of that draft
// reuses what the first attempt used rather than minting another.
func TestScheduleTextMintsNonceForCallerWithoutOne(t *testing.T) {
	draft := ScheduledText{Account: "9", Peer: "user:9", Text: "reminder", ScheduleDate: int(time.Now().Unix()) + 3600}
	var sent []int64
	rpc := scheduledTextFunc(func(_ context.Context, r *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error) {
		sent = append(sent, r.RandomID)
		msg := &tg.Message{ID: 11, Date: draft.ScheduleDate, Message: r.Message, PeerID: &tg.PeerUser{UserID: 9}}
		return &tg.Updates{Updates: []tg.UpdateClass{&tg.UpdateMessageID{ID: 11, RandomID: r.RandomID}, &tg.UpdateNewScheduledMessage{Message: msg}}}, nil
	})
	if err := submitScheduledText(context.Background(), rpc, draft, &tg.InputPeerSelf{}, func() bool { return true }); err != nil {
		t.Fatalf("first send: %v", err)
	}
	if len(sent) != 1 || sent[0] <= 0 {
		t.Fatalf("a nonce is minted when the caller has none: %v", sent)
	}
}
