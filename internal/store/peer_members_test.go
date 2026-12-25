package store

import (
	"path/filepath"
	"testing"
)

// The header reads the count from the peer row. A live profile is the freshest
// word on it, so it is written there, and a zero is Telegram not saying rather
// than a chat of nobody: it must never clear a count already known.
func TestPeerMembersKeepsTheNewestCount(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()

	peer := Peer{Key: "channel:9", Kind: KindChannel, ID: 9, Title: "DUMMY", Members: 47}
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	assert := func(want int, why string) {
		t.Helper()
		got, err := st.GetPeer(peer.Key)
		if err != nil {
			t.Fatal(err)
		}
		if got.Members != want {
			t.Fatalf("%s: members=%d want=%d", why, got.Members, want)
		}
		rows, err := st.PeersByKeys(t.Context(), []string{peer.Key})
		if err != nil {
			t.Fatal(err)
		}
		if row := rows[peer.Key]; row.Members != want {
			t.Fatalf("%s: list row members=%d want=%d", why, row.Members, want)
		}
	}

	assert(47, "a count on the peer row is stored")

	// A dialog list does not always repeat the count, so a later upsert that
	// carries none must leave the known one standing.
	peer.Members = 0
	if err := st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	assert(47, "an upsert without a count keeps the known one")

	fiftyTwo := 52
	if err := st.SetPeerMembers(peer.Key, &fiftyTwo); err != nil {
		t.Fatal(err)
	}
	assert(52, "a count a live profile reported is recorded")

	// Nil is the profile not saying, which is not the same as zero: it must
	// leave the known count standing.
	if err := st.SetPeerMembers(peer.Key, nil); err != nil {
		t.Fatal(err)
	}
	assert(52, "a profile that did not say does not clear the count")

	zero := 0
	if err := st.SetPeerMembers(peer.Key, &zero); err != nil {
		t.Fatal(err)
	}
	assert(52, "a zero count does not clear the count either")

	// A profile can answer for a chat the store no longer holds; that is not an
	// error, it just has nowhere to go.
	ten := 10
	if err := st.SetPeerMembers("channel:404", &ten); err != nil {
		t.Fatalf("unknown peer: %v", err)
	}
}
