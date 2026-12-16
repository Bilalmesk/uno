package store

import (
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

func TestDeletedUserMigrationRetainsHistoryWithoutRestoringIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old-cache.db")
	legacy, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.Exec(strings.ReplaceAll(schema, "  is_deleted  INTEGER NOT NULL DEFAULT 0,\n", "")); err != nil {
		legacy.Close()
		t.Fatal(err)
	}
	if _, err := legacy.Exec(`INSERT INTO peers (key, kind, id, title, username, phone, photo_id)
VALUES ('user:9','user',9,'Old Fixture Name','fixture_handle','fixture_phone',17),
       ('user:10','user',10,'Ordinary Fixture','','',0)`); err != nil {
		legacy.Close()
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}

	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if p, err := s.GetPeer("user:9"); err != nil || p.Deleted || p.Title != "Old Fixture Name" {
		t.Fatalf("cached users must not be classified during migration: %+v %v", p, err)
	}
	if err := s.UpsertDialog(Dialog{PeerKey: "user:9", TopMessage: 74}); err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertMessage(Message{PeerKey: "user:9", MsgID: 74, SenderKey: "user:9", Text: "synthetic searchable history"}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetPeerStatus("user:9", "online", 789); err != nil {
		t.Fatal(err)
	}
	deleted := Peer{Key: "user:9", Kind: KindUser, ID: 9, Deleted: true}
	if changed, err := s.MarkUserDeleted(deleted); err != nil || !changed {
		t.Fatalf("first positive deletion: changed=%v err=%v", changed, err)
	}
	if changed, err := s.MarkUserDeleted(deleted); err != nil || changed {
		t.Fatalf("repeated positive deletion: changed=%v err=%v", changed, err)
	}
	if err := s.UpsertPeer(Peer{Key: "user:9", Kind: KindUser, ID: 9, Title: "Late Fixture Name",
		Username: "late_fixture", Phone: "late_fixture_phone", PhotoID: 19, Verified: true}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetPeerStatus("user:9", "online", 901); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	p, err := s.GetPeer("user:9")
	if err != nil || !p.Deleted || p.Title != "Deleted Account" || p.Username != "" || p.Phone != "" ||
		p.PhotoID != 0 || p.Status != "" || p.StatusAt != 0 || p.Verified {
		t.Fatalf("deleted identity was not durable or kept identifying fields: %+v %v", p, err)
	}
	if a, err := s.GetPeer("user:10"); err != nil || a.Deleted || a.Title != "Ordinary Fixture" {
		t.Fatalf("ordinary peer changed: %+v %v", a, err)
	}
	if all, err := s.Peers(); err != nil || len(all) != 2 || !all[0].Deleted && !all[1].Deleted {
		t.Fatalf("peer list did not preserve deletion: %+v %v", all, err)
	}
	if chats, err := s.Dialogs(); err != nil || len(chats) != 1 || chats[0].TopMessage != 74 {
		t.Fatalf("deleting an account must not delete its chat: %+v %v", chats, err)
	}
	if hits, err := s.Search("synthetic", 40); err != nil || len(hits) != 1 || !hits[0].PeerDeleted ||
		hits[0].Title != "Deleted Account" || hits[0].Deleted {
		t.Fatalf("deleted account and deleted message must be distinct in search: %+v %v", hits, err)
	}
}
