package tg

import (
	"database/sql"
	"errors"
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestKeepDeletedNeverKeepsKnownTelegramAutoDelete(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(t.Context(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()

	const key = "channel:9"
	timed := &tg.Message{ID: 5, Date: 1765858750, Message: "frostedlupine", TTLPeriod: 5,
		PeerID: &tg.PeerChannel{ChannelID: 9}}
	plain := &tg.Message{ID: 6, Date: 1765858751, Message: "ordinarylupine",
		PeerID: &tg.PeerChannel{ChannelID: 9}}
	first := m.cacheMessage(key, timed)
	if first.TTL != 0 {
		t.Fatalf("message timer must not masquerade as media TTL: %+v", first)
	}
	m.cacheMessage(key, plain)
	dialog := store.Dialog{PeerKey: key, TopMessage: 6, ReadInbox: 2, ReadOutbox: 3, Unread: 4}
	if err := st.UpsertDialog(dialog); err != nil {
		t.Fatal(err)
	}
	// A timed entry attributed to another Telegram peer must not classify
	// this channel's ordinary message with the same numeric ID.
	mismatched := *plain
	mismatched.PeerID, mismatched.TTLPeriod = &tg.PeerChannel{ChannelID: 10}, 5
	m.cacheMessage(key, &mismatched)
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:10", MsgID: 5, Text: "siblinglupine"}); err != nil {
		t.Fatal(err)
	}
	// A later view/cache response that omitted timer metadata cannot turn a
	// known auto-delete message into an ordinary one.
	timed.TTLPeriod = 0
	m.cacheMessage(key, timed)

	if err := m.onAnyDeleteMessages(t.Context(), tg.Entities{}, 9, []int{5, 6}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage(key, 5); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("auto-delete row: %v, want no row", err)
	}
	if hits, err := st.SearchPeer("frostedlupine", key, 5); err != nil || len(hits) != 0 {
		t.Fatalf("auto-delete search hits: %v, err %v", hits, err)
	}
	if sibling, err := st.GetMessage("channel:10", 5); err != nil || sibling.Deleted || sibling.Text != "siblinglupine" {
		t.Fatalf("other channel's same message ID: %+v, %v", sibling, err)
	}
	if kept, err := st.GetMessage(key, 6); err != nil || !kept.Deleted || kept.Text != plain.Message {
		t.Fatalf("ordinary opt-in retention: %+v, %v", kept, err)
	}
	dialogs, err := st.Dialogs()
	if err != nil || len(dialogs) != 1 || dialogs[0].PeerKey != key || dialogs[0].ReadInbox != dialog.ReadInbox ||
		dialogs[0].ReadOutbox != dialog.ReadOutbox || dialogs[0].Unread != dialog.Unread {
		t.Fatalf("local deletion touched read state: %+v, %v", dialogs, err)
	}
	for _, expected := range []struct {
		id   int
		keep bool
	}{{6, true}, {5, false}} {
		var e Event
		select {
		case e = <-events:
		case <-time.After(time.Second):
			t.Fatal("missing deletion event")
		}
		data, ok := e.Data.(map[string]any)
		ids, _ := data["ids"].([]int)
		if !ok || e.Type != "delete" || data["peer_key"] != key || len(ids) != 1 || ids[0] != expected.id ||
			(data["kept"] == true) != expected.keep {
			t.Fatalf("unexpected event: %+v", e)
		}
	}
	select {
	case e := <-events:
		t.Fatalf("unexpected additional event: %v", e.Type)
	default:
	}
}
