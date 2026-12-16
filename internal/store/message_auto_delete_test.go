package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
)

func TestAutoDeleteRetentionMigratesAndSurvivesReopen(t *testing.T) {
	file := filepath.Join(t.TempDir(), "legacy.db")
	legacy, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	const peer = "user:17"
	if err := legacy.UpsertMessage(Message{PeerKey: peer, MsgID: 1, Text: "legacythyme"}); err != nil {
		t.Fatal(err)
	}
	// Emulate the actual previous schema, including an existing indexed row.
	if _, err := legacy.db.Exec("ALTER TABLE messages DROP COLUMN auto_delete"); err != nil {
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	upgraded, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	if old, err := upgraded.GetMessage(peer, 1); err != nil || old.Deleted || old.Text != "legacythyme" {
		t.Fatalf("migration purged or changed an unclassified row: %+v, %v", old, err)
	}
	known := Message{PeerKey: peer, MsgID: 2, Text: "timedthyme", AutoDelete: true}
	wire, err := json.Marshal(known)
	if err != nil {
		t.Fatal(err)
	}
	plain := known
	plain.AutoDelete = false
	wirePlain, err := json.Marshal(plain)
	if err != nil || string(wire) != string(wirePlain) {
		t.Fatal("local retention marker changed the public message payload")
	}
	if err := upgraded.UpsertMessage(known); err != nil {
		t.Fatal(err)
	}
	if err := upgraded.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := reopened.UpsertMessage(plain); err != nil {
		t.Fatal(err)
	}
	if kept, err := reopened.MarkDeleted(peer, 2, 10); err != nil || kept {
		t.Fatalf("known auto-delete after reopen and partial update: kept=%v, %v", kept, err)
	}
	if _, err := reopened.GetMessage(peer, 2); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected exact known row to be removed: %v", err)
	}
	if hits, err := reopened.SearchPeer("timedthyme", peer, 5); err != nil || len(hits) != 0 {
		t.Fatalf("expired index entry was not removed: %d hits, %v", len(hits), err)
	}
	if kept, err := reopened.MarkDeleted(peer, 1, 10); err != nil || !kept {
		t.Fatalf("unchanged opt-in behavior for legacy message: kept=%v, %v", kept, err)
	}
}
