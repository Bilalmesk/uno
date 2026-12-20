package store

import (
	"fmt"
	"testing"
)

func TestChatListPreviewsAndReadMarkers(t *testing.T) {
	s := openTest(t)
	for _, key := range []string{"user:1", "user:2"} {
		if err := s.UpsertDialog(Dialog{PeerKey: key, Folder: 1, ReadInbox: 7, ReadProvisional: 8, ReadOutbox: 12}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.UpsertPeer(Peer{Key: "user:1", Kind: KindUser, ID: 1, Title: "One"}); err != nil {
		t.Fatal(err)
	}
	putIncoming(t, s, "user:1", 25, "latest")
	putIncoming(t, s, "user:1", 24, "older")
	putIncoming(t, s, "user:3", 26, "no dialog")
	peers, last, err := s.DialogPreviews(t.Context())
	if err != nil || len(peers) != 1 || peers["user:1"].Title != "One" || len(last) != 1 || last["user:1"].Text != "latest" {
		t.Fatalf("peers=%v last=%v err=%v", peers, last, err)
	}
	inbox, outbox, err := s.HistoryReadMarkers(t.Context(), "user:1")
	if err != nil || inbox != 7 || outbox != 12 {
		t.Fatalf("markers %d/%d %v", inbox, outbox, err)
	}
	inbox, outbox, err = s.HistoryReadMarkers(t.Context(), "user:3")
	if err != nil || inbox != 0 || outbox != 0 {
		t.Fatalf("uncached markers %d/%d %v", inbox, outbox, err)
	}
}

func BenchmarkHistoryReadMarkers(b *testing.B) {
	s, err := Open(b.TempDir() + "/bench.db")
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	for i := range 1000 {
		if err := s.UpsertDialog(Dialog{PeerKey: fmt.Sprintf("user:%d", i+1), ReadInbox: i}); err != nil {
			b.Fatal(err)
		}
	}
	b.ResetTimer()
	for b.Loop() {
		if _, _, err := s.HistoryReadMarkers(b.Context(), "user:500"); err != nil {
			b.Fatal(err)
		}
	}
}
