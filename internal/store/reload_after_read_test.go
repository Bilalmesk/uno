package store

import (
	"context"
	"testing"
)

// The case he reported: reading a chat takes the count to zero, and a reload
// must not bring it back. A dialog page fetched before the read lands after it,
// carrying the count it saw, and it knows nothing the read did not already
// settle: its read_inbox is behind ours and its top_message is not newer.
func TestAReloadAfterAReadDoesNotBringTheCountBack(t *testing.T) {
	st := openTest(t)
	const key = "user:4"
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 2, UnreadMentions: 1, TopMessage: 11, OrderTS: 30, ReadInbox: 9}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ConfirmReadThrough(context.Background(), key, 11); err != nil {
		t.Fatal(err)
	}
	// The page that was in flight when the read happened.
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 2, UnreadMentions: 1, TopMessage: 11, OrderTS: 30, ReadInbox: 9}); err != nil {
		t.Fatal(err)
	}
	got := findDialog(t, st, key)
	if got.Unread != 0 || got.UnreadMentions != 0 {
		t.Fatalf("after a stale page landed: unread %d mentions %d, want 0 and 0", got.Unread, got.UnreadMentions)
	}
}
