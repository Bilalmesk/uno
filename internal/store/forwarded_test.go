package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestForwardOriginUpgradeAndIsolation(t *testing.T) {
	// A pre-upgrade cache has a body and sender, but no origin columns.
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(schema + `INSERT INTO messages(peer_key,msg_id,sender_key,text) VALUES('chat:10',42,'user:7','old text')`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	first, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	old, err := first.GetMessage("chat:10", 42)
	if err != nil || old.Text != "old text" || old.SenderKey != "user:7" || old.Forwarded || old.ForwardKey != "" || old.ForwardName != "" {
		t.Fatalf("legacy row: %+v, %v", old, err)
	}
	second := openTest(t)
	old.ForwardKey = "user:88"
	old.ForwardName = "Stale snapshot"
	for _, st := range []*Store{first, second} {
		if err := st.UpsertMessage(old); err != nil {
			t.Fatal(err)
		}
	}
	check := func(st *Store, want string) {
		t.Helper()
		got, err := st.GetMessage("chat:10", 42)
		if err != nil || got.ForwardName != want || got.ForwardKey != old.ForwardKey {
			t.Fatalf("account label: %+v, %v", got, err)
		}
	}
	peer := Peer{Kind: "user", Key: old.ForwardKey, ID: 88, Title: "Local Contact"}
	if err := first.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	check(first, peer.Title)
	check(second, "")
	peer.Deleted = true
	if _, err := first.MarkUserDeleted(peer); err != nil {
		t.Fatal(err)
	}
	check(first, DeletedAccountTitle)
	check(second, "")
}

func TestBareForwardSurvivesPartialAndStaleCopies(t *testing.T) {
	st := openTest(t)
	msg := Message{PeerKey: "chat:9", MsgID: 42, EditTS: 20, Text: "Body", ForwardName: "Earlier name"}
	if err := st.UpsertMessage(msg); err != nil {
		t.Fatal(err)
	}
	msg.ForwardName = ""
	msg.Forwarded = true
	for _, row := range []Message{
		msg,
		{PeerKey: msg.PeerKey, MsgID: msg.MsgID, EditTS: 20},
		{PeerKey: msg.PeerKey, MsgID: msg.MsgID, EditTS: 19, ForwardKey: "user:8"},
	} {
		if err := st.UpsertMessage(row); err != nil {
			t.Fatal(err)
		}
		got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
		if err != nil || !got.Forwarded || got.ForwardKey != "" || got.ForwardName != "" {
			t.Fatalf("after %+v: %+v, %v", row, got, err)
		}
	}
}

func TestBareForwardClearsLinkedPeer(t *testing.T) {
	st := openTest(t)
	peer := Peer{Kind: "user", Key: "user:8", ID: 8, Title: "Linked source"}
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	msg := Message{PeerKey: "chat:9", MsgID: 43, EditTS: 20, Text: "Body", ForwardKey: peer.Key}
	if err := st.UpsertMessage(msg); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
	if err != nil || !got.Forwarded || got.ForwardKey != peer.Key || got.ForwardName != peer.Title {
		t.Fatalf("linked forward was not seeded: %+v, %v", got, err)
	}
	bare := msg
	bare.Forwarded = true
	bare.ForwardKey = ""
	stale := msg
	stale.EditTS--
	for _, row := range []Message{
		bare,
		{PeerKey: msg.PeerKey, MsgID: msg.MsgID, EditTS: msg.EditTS},
		stale,
	} {
		if err := st.UpsertMessage(row); err != nil {
			t.Fatal(err)
		}
		got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
		if err != nil || !got.Forwarded || got.ForwardKey != "" || got.ForwardName != "" {
			t.Fatalf("linked origin survived or returned after %+v: %+v, %v", row, got, err)
		}
		rows, err := st.Messages(msg.PeerKey, 0, 10)
		if err != nil || len(rows) != 1 || !rows[0].Forwarded || rows[0].ForwardKey != "" || rows[0].ForwardName != "" {
			t.Fatalf("history projection after %+v: %+v, %v", row, rows, err)
		}
	}
}

// A partial non-forward copy at the same revision must not clear a header it
// does not speak about: only a copy that says it is forwarded is evidence the
// header is gone.
func TestPartialCopyKeepsLinkedPeer(t *testing.T) {
	st := openTest(t)
	peer := Peer{Kind: "user", Key: "user:8", ID: 8, Title: "Linked source"}
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	msg := Message{PeerKey: "chat:10", MsgID: 44, EditTS: 20, Text: "Body", ForwardKey: peer.Key}
	if err := st.UpsertMessage(msg); err != nil {
		t.Fatal(err)
	}
	partial := Message{PeerKey: msg.PeerKey, MsgID: msg.MsgID, EditTS: msg.EditTS, Text: "Body"}
	if err := st.UpsertMessage(partial); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
	if err != nil || !got.Forwarded || got.ForwardKey != peer.Key || got.ForwardName != peer.Title {
		t.Fatalf("a non-forward partial copy cleared the header: %+v, %v", got, err)
	}
}
