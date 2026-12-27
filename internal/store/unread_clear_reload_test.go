package store

import (
	"context"
	"testing"
)

// The report this covers, in the owner's words: "the unread count not decrease
// at all". Two things have to be true of the row after he reads a chat: the
// count is zero, and it is still zero when the chat list reloads - because the
// page that reloads with was fetched before the read, and it carries the count
// the read cleared.
//
// The fix for this landed before this test existed, so the proof is a revert:
// with 7a37bf0a's clearing taken out, the second and third assertions below
// fail on the stale page putting the badge back.
func TestReadingAChatClearsItsCountAndAReloadKeepsItClear(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	const key = "user:4"

	// A chat with five unread, two of them mentioning him, newest message 11.
	if err := st.UpsertDialog(Dialog{
		PeerKey: key, Unread: 5, UnreadMentions: 2, TopMessage: 11, OrderTS: 30, ReadInbox: 9,
	}); err != nil {
		t.Fatal(err)
	}

	// He opens it and reads to the end: the page acknowledges through 11.
	if ok, err := st.ConfirmReadThrough(ctx, key, 11); err != nil {
		t.Fatal(err)
	} else if !ok {
		t.Fatal("the read was refused on a chat whose newest message it reached")
	}
	read := findDialog(t, st, key)
	if read.Unread != 0 || read.UnreadMentions != 0 {
		t.Fatalf("after reading the chat: unread %d mentions %d, want 0 and 0", read.Unread, read.UnreadMentions)
	}

	// The chat list reloads from a page fetched before the read. It is the same
	// state seen again - same newest message, same cursor - and it still carries
	// the five unread it saw. The badge must not come back.
	if err := st.UpsertDialog(Dialog{
		PeerKey: key, Unread: 5, UnreadMentions: 2, TopMessage: 11, OrderTS: 30, ReadInbox: 9,
	}); err != nil {
		t.Fatal(err)
	}
	reloaded := findDialog(t, st, key)
	if reloaded.Unread != 0 || reloaded.UnreadMentions != 0 {
		t.Fatalf("after the reload: unread %d mentions %d, want 0 and 0 - the badge came back on a chat he had read",
			reloaded.Unread, reloaded.UnreadMentions)
	}

	// And it stays clear across a second reload, which is what he would see if
	// the list refreshed again before anything new arrived.
	if err := st.UpsertDialog(Dialog{
		PeerKey: key, Unread: 5, UnreadMentions: 2, TopMessage: 11, OrderTS: 30, ReadInbox: 9,
	}); err != nil {
		t.Fatal(err)
	}
	again := findDialog(t, st, key)
	if again.Unread != 0 || again.UnreadMentions != 0 {
		t.Fatalf("after a second reload: unread %d mentions %d, want 0 and 0", again.Unread, again.UnreadMentions)
	}
}
