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
	if err != nil || old.Text != "old text" || old.SenderKey != "user:7" || old.ForwardKey != "" || old.ForwardName != "" {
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
