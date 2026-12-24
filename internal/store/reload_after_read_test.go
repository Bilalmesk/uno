package store

import (
	"context"
	"testing"
)

// A dialog page that lands after a read, and the five things it may do to the
// count. Each case is named so a regression says which behaviour broke rather
// than "the unread test failed".
func reloadCase(t *testing.T, top, unread, readInbox int) Dialog {
	t.Helper()
	st := openTest(t)
	const key = "user:4"
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 3, UnreadMentions: 1, TopMessage: 11, OrderTS: 30, ReadInbox: 9}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ConfirmReadThrough(context.Background(), key, 11); err != nil {
		t.Fatal(err)
	}
	before := findDialog(t, st, key)
	if before.Unread != 0 || before.UnreadMentions != 0 {
		t.Fatalf("the read did not clear the row: unread %d mentions %d", before.Unread, before.UnreadMentions)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: unread, UnreadMentions: 1, TopMessage: top, OrderTS: 30, ReadInbox: readInbox}); err != nil {
		t.Fatal(err)
	}
	return findDialog(t, st, key)
}

// A page fetched before the read and before the newest message knows nothing
// the read did not settle. This is the page that put the badge back.
func TestAPageBehindTheReadDropsItsCount(t *testing.T) {
	got := reloadCase(t, 9, 2, 9)
	if got.Unread != 0 || got.UnreadMentions != 0 {
		t.Fatalf("after a page behind the read: unread %d mentions %d, want 0 and 0", got.Unread, got.UnreadMentions)
	}
}

// A page at a newer message wins: something arrived that the read never saw.
func TestANewerPageWins(t *testing.T) {
	got := reloadCase(t, 12, 3, 9)
	if got.Unread != 3 {
		t.Fatalf("after a newer page: unread %d, want 3", got.Unread)
	}
}

// A page whose cursor is level with ours is the same state seen again, and it
// sets the count rather than being held at zero.
func TestAnEqualCursorSetsTheCount(t *testing.T) {
	got := reloadCase(t, 11, 1, 11)
	if got.Unread != 1 {
		t.Fatalf("after a page at the same cursor: unread %d, want 1", got.Unread)
	}
}

// A cursor ahead of ours is how a read on another device reaches this cache.
func TestACursorAheadOfOursLands(t *testing.T) {
	st := openTest(t)
	const key = "user:4"
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 3, UnreadMentions: 1, TopMessage: 11, OrderTS: 30, ReadInbox: 9}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 0, TopMessage: 11, OrderTS: 30, ReadInbox: 12}); err != nil {
		t.Fatal(err)
	}
	got := findDialog(t, st, key)
	if got.Unread != 0 || got.UnreadMentions != 0 {
		t.Fatalf("after a page read further than us: unread %d mentions %d, want 0 and 0", got.Unread, got.UnreadMentions)
	}
}

// An older page may still raise the count: it was fetched before a message that
// is itself above everything we have read.
func TestAnOlderPageMayRaiseTheCount(t *testing.T) {
	st := openTest(t)
	const key = "user:4"
	// Read up to 5 in a chat whose newest message is 11: the row is clear at 0
	// with the newest message still ahead of what was read.
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 0, TopMessage: 11, OrderTS: 30, ReadInbox: 5}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 2, TopMessage: 8, OrderTS: 30, ReadInbox: 3}); err != nil {
		t.Fatal(err)
	}
	got := findDialog(t, st, key)
	if got.Unread != 2 {
		t.Fatalf("after an older page above our read cursor: unread %d, want 2", got.Unread)
	}
}
