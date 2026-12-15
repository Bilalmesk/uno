package tg

import (
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func TestDialogEditUpdateHasExplicitSemanticsAndDoesNotAdvanceUnread(t *testing.T) {
	m := dialogPageManager(t)
	events, close := m.hub.Subscribe()
	defer close()
	peer := &tg.PeerUser{UserID: 5}
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: "user:5", TopMessage: 44, OrderTS: 120, Unread: 1}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int{43, 44} {
		if err := m.onAnyEditMessage(t.Context(), tg.Entities{}, &tg.Message{PeerID: peer, ID: id, Date: 60, EditDate: 130, Message: "edited"}); err != nil {
			t.Fatal(err)
		}
		select {
		case event := <-events:
			p := event.Data.(map[string]any)
			if event.Type != "message" || p["edited"] != true || p["peer_key"] != "user:5" || p["message"].(store.Message).MsgID != id {
				t.Fatalf("edit event was not explicit or had wrong identity: %+v", event)
			}
		default:
			t.Fatal("missing edit update")
		}
	}
	for i, id := range []int{44, 45, 45} {
		if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, &tg.Message{PeerID: peer, ID: id, Date: 140 + i, Message: "received"}); err != nil {
			t.Fatal(err)
		}
		select {
		case event := <-events:
			if p := event.Data.(map[string]any); p["edited"] == true {
				t.Fatalf("new message was marked as an edit: %+v", event)
			}
		default:
			t.Fatal("missing message update")
		}
	}
	rows, err := m.st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].TopMessage != 45 || rows[0].OrderTS != 141 || rows[0].Unread != 2 {
		t.Fatalf("edits or duplicate deliveries changed dialog incorrectly: %+v, %v", rows, err)
	}
}
