package tg

import (
	"path/filepath"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func counterTestManager(t *testing.T) (*Manager, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}, st
}

// A channel post's view counter and comment count travel from Telegram's
// Message into the cache; a message without them, or in a supergroup, stores 0
// so the interface draws nothing rather than a zero.
func TestMessageForCacheReadsViewsAndReplies(t *testing.T) {
	m, _ := counterTestManager(t)
	channel := &tg.PeerChannel{ChannelID: 70}
	post := &tg.Message{ID: 5, PeerID: channel, Date: 100, Message: "post"}
	post.SetViews(1200)
	post.SetReplies(tg.MessageReplies{Comments: true, Replies: 7})
	got := m.messageForCache("channel:70", post)
	if got.Views != 1200 || got.Replies != 7 {
		t.Fatalf("channel post counters: views=%d replies=%d", got.Views, got.Replies)
	}

	// A supergroup message may carry replies (a thread) but no view counter.
	group := &tg.Message{ID: 6, PeerID: channel, Date: 101, Message: "in a group"}
	group.SetReplies(tg.MessageReplies{Replies: 2})
	got = m.messageForCache("channel:70", group)
	if got.Views != 0 || got.Replies != 2 {
		t.Fatalf("supergroup thread: views=%d replies=%d", got.Views, got.Replies)
	}

	plain := &tg.Message{ID: 7, PeerID: &tg.PeerUser{UserID: 4}, Date: 102, Message: "hi"}
	if got = m.messageForCache("user:4", plain); got.Views != 0 || got.Replies != 0 {
		t.Fatalf("plain message got counters: %+v", got)
	}
}

// A live updateChannelMessageViews moves the cached counter and publishes a
// message_views event only when the row actually changed, so a stale or
// uncached id is a quiet no-op and the open chat can repaint just the counter.
func TestOnChannelMessageViewsUpdatesCacheAndPublishes(t *testing.T) {
	m, st := counterTestManager(t)
	key := "channel:70"
	if err := st.UpsertMessage(store.Message{PeerKey: key, MsgID: 5, SenderKey: key, TS: 100, Text: "post", Views: 1200}); err != nil {
		t.Fatal(err)
	}
	events, stop := m.hub.Subscribe()
	defer stop()
	views := func() int {
		t.Helper()
		got, err := st.GetMessage(key, 5)
		if err != nil {
			t.Fatal(err)
		}
		return got.Views
	}
	drain := func() []Event {
		var out []Event
		for {
			select {
			case ev := <-events:
				out = append(out, ev)
			default:
				return out
			}
		}
	}

	if err := m.onChannelMessageViews(t.Context(), tg.Entities{}, &tg.UpdateChannelMessageViews{ChannelID: 70, ID: 5, Views: 1250}); err != nil {
		t.Fatal(err)
	}
	if got := views(); got != 1250 {
		t.Fatalf("views after update = %d, want 1250", got)
	}
	evs := drain()
	if len(evs) != 1 || evs[0].Type != "message_views" {
		t.Fatalf("events after live view: %+v", evs)
	}
	data, _ := evs[0].Data.(map[string]any)
	if data["peer_key"] != key || data["msg_id"] != 5 || data["views"] != 1250 {
		t.Fatalf("message_views payload: %+v", data)
	}

	// A repeated or lower count, an uncached id, and a zero change nothing and
	// publish nothing.
	for _, u := range []*tg.UpdateChannelMessageViews{
		{ChannelID: 70, ID: 5, Views: 1250},
		{ChannelID: 70, ID: 5, Views: 1200},
		{ChannelID: 70, ID: 99, Views: 900},
		{ChannelID: 70, ID: 5, Views: 0},
	} {
		if err := m.onChannelMessageViews(t.Context(), tg.Entities{}, u); err != nil {
			t.Fatal(err)
		}
	}
	if evs := drain(); len(evs) != 0 {
		t.Fatalf("no-op view updates published: %+v", evs)
	}
	if got := views(); got != 1250 {
		t.Fatalf("views moved after no-op updates: %d", got)
	}
}
