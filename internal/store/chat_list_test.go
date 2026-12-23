package store

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"testing"
)

func TestPeersByKeys(t *testing.T) {
	s := openTest(t)
	var keys []string
	want := map[string]Peer{}
	for i := 1; i <= 805; i++ {
		key := fmt.Sprintf("user:%d", i)
		keys = append(keys, key, key)
		// Unknown identities must stay absent, even across chunk boundaries.
		if i%5 == 0 {
			continue
		}
		p := Peer{Key: key, Kind: KindUser, ID: int64(i), Title: key, Deleted: i == 803}
		if err := s.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
		stored, err := s.GetPeer(key)
		if err != nil {
			t.Fatal(err)
		}
		want[key] = stored
	}
	if err := s.UpsertPeer(Peer{Key: "user:900", Kind: KindUser, ID: 900}); err != nil {
		t.Fatal(err)
	}
	keys = append(keys, "", "user:1' OR 1=1 --")
	got, err := s.PeersByKeys(t.Context(), keys)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("batch identity mismatch: got %d, want %d, err %v", len(got), len(want), err)
	}
	if empty, err := s.PeersByKeys(t.Context(), nil); err != nil || len(empty) != 0 {
		t.Fatalf("empty lookup: %v %v", empty, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.PeersByKeys(ctx, []string{"user:1"}); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled lookup returned %v", err)
	}
}

func BenchmarkSenderReads(b *testing.B) {
	s, err := Open(b.TempDir() + "/senders.db")
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	var keys []string
	for i := 1; i <= 800; i++ {
		key := fmt.Sprintf("user:%d", i)
		keys = append(keys, key)
		if err := s.UpsertPeer(Peer{Key: key, Kind: KindUser, ID: int64(i), Title: key}); err != nil {
			b.Fatal(err)
		}
	}
	for _, n := range []int{50, 800} {
		b.Run(fmt.Sprintf("individual-%d", n), func(b *testing.B) {
			for b.Loop() {
				peers := map[string]Peer{}
				for _, key := range keys[:n] {
					p, err := s.GetPeer(key)
					if err != nil {
						b.Fatal(err)
					}
					peers[key] = p
				}
				if len(peers) != n {
					b.Fatal(len(peers))
				}
			}
		})
		b.Run(fmt.Sprintf("batch-%d", n), func(b *testing.B) {
			for b.Loop() {
				peers, err := s.PeersByKeys(b.Context(), keys[:n])
				if err != nil || len(peers) != n {
					b.Fatalf("got %d peers: %v", len(peers), err)
				}
			}
		})
	}
}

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
	inbox, outbox, known, err := s.HistoryReadMarkers(t.Context(), "user:1")
	if err != nil || inbox != 7 || outbox != 12 || !known {
		t.Fatalf("markers %d/%d %v", inbox, outbox, err)
	}
	inbox, outbox, known, err = s.HistoryReadMarkers(t.Context(), "user:3")
	if err != nil || inbox != 0 || outbox != 0 || known {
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
		if _, _, _, err := s.HistoryReadMarkers(b.Context(), "user:500"); err != nil {
			b.Fatal(err)
		}
	}
}

// A default zero from a placeholder row is not an observed read cursor.
// Snapshot/confirmed updates supply the evidence, and the additive migration
// keeps old positive real cursors while waiting to observe an old zero again.
func TestHistoryReadMarkerProvenance(t *testing.T) {
	s := openTest(t)
	const key = "channel:17"
	check := func(wantInbox int, wantKnown bool) {
		t.Helper()
		inbox, _, known, err := s.HistoryReadMarkers(t.Context(), key)
		if err != nil || inbox != wantInbox || known != wantKnown {
			t.Fatalf("read floor=%d known=%t err=%v; want %d/%t", inbox, known, err, wantInbox, wantKnown)
		}
	}
	check(0, false)
	if err := s.TouchPendingDialog(key, 1); err != nil {
		t.Fatal(err)
	}
	check(0, false)
	if err := s.TouchDialog(key, 7, 2, 1); err != nil {
		t.Fatal(err)
	}
	check(0, false)
	if err := s.UpsertDialog(Dialog{PeerKey: key, TopMessage: 7, Unread: 1, ReadInbox: 0}); err != nil {
		t.Fatal(err)
	}
	check(0, true)
	if err := s.TouchDialog(key, 8, 3, 1); err != nil {
		t.Fatal(err)
	}
	check(0, true)
	if _, err := s.db.Exec("UPDATE dialogs SET read_inbox_known=0,read_inbox=6 WHERE peer_key=?", key); err != nil {
		t.Fatal(err)
	}
	check(6, true)
	if _, err := s.db.Exec("UPDATE dialogs SET read_inbox_known=0,read_inbox=0 WHERE peer_key=?", key); err != nil {
		t.Fatal(err)
	}
	check(0, false)
	if err := s.SetDialogReadInbox(key, 0, 2); err != nil {
		t.Fatal(err)
	}
	check(0, true)
	if _, err := s.db.Exec("UPDATE dialogs SET read_inbox=9999999999999 WHERE peer_key=?", key); err != nil {
		t.Fatal(err)
	}
	check(9999999999999, false)
}
