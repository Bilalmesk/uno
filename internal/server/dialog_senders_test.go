package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"uno/internal/store"
)

// The chat list names the person who spoke last in a group, and the list is
// painted long before that group's history is ever opened. So the peer behind a
// dialog's last message has to travel with the dialog, or the name is unknowable
// for every chat the person has not opened.
func TestDialogsCarryTheSenderBehindTheLastMessage(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	seed := []store.Peer{
		{Key: "user:1", Kind: store.KindUser, ID: 1, Title: "Karim"},
		{Key: "chat:3", Kind: store.KindChat, ID: 3, Title: "Build crew"},
		{Key: "user:5", Kind: store.KindUser, ID: 5, Title: "Youssef Bouziani", Phone: "fixture", AccessHash: 42},
		{Key: "channel:9", Kind: store.KindChannel, ID: 9, Title: "Team", Group: true},
		{Key: "user:6", Kind: store.KindUser, ID: 6, Title: "Self", Self: true},
	}
	for _, p := range seed {
		if err := st.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
	}
	for _, d := range []store.Dialog{
		{PeerKey: "user:1", TopMessage: 20},
		{PeerKey: "chat:3", TopMessage: 21},
		{PeerKey: "channel:9", TopMessage: 22},
	} {
		if err := st.UpsertDialog(d); err != nil {
			t.Fatal(err)
		}
	}
	for _, m := range []store.Message{
		// A private chat: the sender is the chat itself, so there is nothing
		// extra to name.
		{PeerKey: "user:1", MsgID: 20, SenderKey: "user:1", Text: "plain incoming"},
		// A group: the speaker is a peer who is not a dialog of their own.
		{PeerKey: "chat:3", MsgID: 21, SenderKey: "user:5", Text: "the build is green"},
		// A sender with no peer row must not become a fabricated identity.
		{PeerKey: "channel:9", MsgID: 22, SenderKey: "user:77", Text: "posted"},
	} {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	// No Telegram manager: the reply is built from the local cache only.
	s := &Server{st: st}
	rec := httptest.NewRecorder()
	s.handleDialogs(rec, httptest.NewRequest(http.MethodGet, "/api/dialogs", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d body %q", rec.Code, rec.Body)
	}
	var payload struct {
		Dialogs []DialogView          `json:"dialogs"`
		Senders map[string]store.Peer `json:"senders"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("body %q: %v", rec.Body, err)
	}
	if len(payload.Dialogs) != 3 {
		t.Fatalf("want 3 dialogs, got %d", len(payload.Dialogs))
	}
	if len(payload.Senders) != 1 || payload.Senders["user:5"].Phone != "" || payload.Senders["user:5"].AccessHash != 0 {
		t.Fatalf("a group preview should only carry the speaker label: %+v", payload.Senders)
	}
	if got := payload.Senders["user:5"].Title; got != "Youssef Bouziani" {
		t.Fatalf("group sender missing or mislabelled: %+v", payload.Senders)
	}
	// A private chat's sender is already on screen as the row itself.
	if _, found := payload.Senders["user:1"]; found {
		t.Fatalf("a private chat should not carry a separate sender: %+v", payload.Senders)
	}
	// An unknown sender stays unknown: the row shows no name rather than
	// inventing one from the key.
	if _, found := payload.Senders["user:77"]; found {
		t.Fatalf("an unresolved sender must not be fabricated: %+v", payload.Senders["user:77"])
	}
	// Each sender is read once, however many dialogs share them.
	shared := httptest.NewRecorder()
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:9", MsgID: 23, SenderKey: "user:5", Text: "cross-posted"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: "channel:9", TopMessage: 23}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "user:1", MsgID: 24, SenderKey: "user:6", Out: true, Text: "sent"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: "user:1", TopMessage: 24}); err != nil {
		t.Fatal(err)
	}
	s.handleDialogs(shared, httptest.NewRequest(http.MethodGet, "/api/dialogs", nil))
	var again struct {
		Dialogs []DialogView          `json:"dialogs"`
		Senders map[string]store.Peer `json:"senders"`
	}
	if err := json.Unmarshal(shared.Body.Bytes(), &again); err != nil || again.Senders["user:5"].Title != "Youssef Bouziani" {
		t.Fatalf("shared sender lost: status %d body %q err %v", shared.Code, shared.Body, err)
	}
	if len(again.Senders) != 1 {
		t.Fatalf("want exactly one sender entry, got %d: %+v", len(again.Senders), again.Senders)
	}
}
