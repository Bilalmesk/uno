package store

import (
	"context"
	"testing"
)

// The rejected stale page must not lower the top against which the next
// in-flight page is classified; otherwise a genuine new unread disappears.
func TestReadThenArrivalThenTwoDelayedPagesProof(t *testing.T) {
	st := openTest(t)
	const peer = "user:720"
	put := func(top, inbox, unread, mentions int, order int64) {
		t.Helper()
		if err := st.UpsertDialog(Dialog{PeerKey: peer, TopMessage: top, ReadInbox: inbox, Unread: unread, UnreadMentions: mentions, OrderTS: order}); err != nil {
			t.Fatal(err)
		}
	}
	put(11, 7, 4, 1, 30)
	if _, err := st.ConfirmReadThrough(context.Background(), peer, 11); err != nil {
		t.Fatal(err)
	}
	if got := findDialog(t, st, peer); got.Unread != 0 || got.ReadInbox != 11 {
		t.Fatalf("read setup did not clear the row: %+v", got)
	}
	put(12, 11, 1, 1, 40)
	if got := findDialog(t, st, peer); got.TopMessage != 12 || got.Unread != 1 || got.UnreadMentions != 1 {
		t.Fatalf("new arrival control did not land: %+v", got)
	}
	// This page was fetched before the read, and carries neither the new
	// arrival nor the current read cursor.
	put(9, 7, 2, 1, 20)
	first := findDialog(t, st, peer)
	if first.Unread != 1 || first.UnreadMentions != 1 {
		t.Errorf("first stale page resurrected or erased counts: %+v", first)
	}
	if first.TopMessage != 12 || first.OrderTS != 40 {
		t.Errorf("first stale page rewound the actual newest message/order: top=%d order=%d want 12,40", first.TopMessage, first.OrderTS)
	}
	// This page was fetched after the read but before the new arrival.
	// It is still older than top12, so may not clear that message's badge.
	put(11, 11, 0, 0, 30)
	second := findDialog(t, st, peer)
	if second.Unread != 1 || second.UnreadMentions != 1 {
		t.Errorf("second delayed page erased genuine unread: unread=%d mentions=%d top=%d want 1,1,12", second.Unread, second.UnreadMentions, second.TopMessage)
	}
	// Positive control: a fresh read from another device remains authoritative.
	put(12, 12, 0, 0, 40)
	if got := findDialog(t, st, peer); got.Unread != 0 || got.UnreadMentions != 0 || got.ReadInbox != 12 {
		t.Errorf("fresh authoritative read did not clear: %+v", got)
	}
}
