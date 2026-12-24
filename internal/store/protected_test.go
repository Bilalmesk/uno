package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// A protected message keeps its flag through the cache, a later partial copy
// without the flag cannot take it away, and a pre-upgrade cache grows the
// column without losing what it already held.
func TestProtectedMessageSurvivesPartialCopies(t *testing.T) {
	// A cache written before this column existed.
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(schema + `INSERT INTO messages(peer_key,msg_id,sender_key,text) VALUES('channel:10',42,'channel:10','forward this and I will find you')`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// The upgrade must not have decided either way about the row it found.
	old, err := st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if old.Protected {
		t.Fatalf("an existing message came back protected after the upgrade")
	}

	// Telegram says the message is protected.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100, Text: "forward this and I will find you", Protected: true}); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Protected {
		t.Fatalf("the stored message lost its protection flag")
	}

	// A later copy of the same version arrives without the flag, the way a bare
	// update does. It must not unprotect the message.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 42, SenderKey: "channel:10", TS: 100, Text: "forward this and I will find you"}); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 42)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Protected {
		t.Fatalf("a partial copy cleared the protection flag")
	}

	// A page read carries it too, because the interface reads messages in pages.
	page, err := st.Messages("channel:10", 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(page) != 1 || !page[0].Protected {
		t.Fatalf("the page read lost the protection flag: %+v", page)
	}

	// An ordinary message in the same chat stays unprotected.
	if err := st.UpsertMessage(Message{PeerKey: "channel:10", MsgID: 43, SenderKey: "channel:10", TS: 101, Text: "ordinary"}); err != nil {
		t.Fatal(err)
	}
	plain, err := st.GetMessage("channel:10", 43)
	if err != nil {
		t.Fatal(err)
	}
	if plain.Protected {
		t.Fatalf("an ordinary message was stored as protected")
	}
}
