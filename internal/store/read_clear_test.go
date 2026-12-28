package store

import (
	"context"
	"testing"
)

// The report was "the unread count not decrease at all": a chat that was read
// kept its badge. Two paths carried it, and this test walks both in the order a
// person would hit them.
//
// First, a busy group. Messages arrived after the page that asked for the read
// was drawn, so the read lands on a cursor the cache has already passed; the
// count must still come down, because the person is looking at the chat and the
// messages below the boundary are the ones they have seen.
//
// Second, the badge must stay down. A dialog page fetched before the read, and
// therefore carrying the count it saw, must not put the badge back - that is a
// reload, and it is the half a test that only checks the response would miss.
//
// The row is read back from the store each time, the way a reload reads it,
// rather than from a value the call returned.
func TestReadingABusyChatClearsTheCountAndItStaysClear(t *testing.T) {
	st := openTest(t)
	const key = "chat:7"
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 4, UnreadMentions: 1, TopMessage: 20, OrderTS: 40, ReadInbox: 12}); err != nil {
		t.Fatal(err)
	}
	// Three messages arrive while the chat is open, the last of them mentioning
	// the reader. The unread count and the @ badge both go up on the row.
	if err := st.TouchDialogMention(key, 21, 50, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := st.TouchDialogMention(key, 23, 60, 2, 0); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Unread != 7 {
		t.Fatalf("before the read: %+v, want unread 7", rows)
	}

	// The person reaches the bottom of the chat: the read is confirmed through
	// the newest message the store holds.
	confirmed, err := st.ConfirmReadThrough(context.Background(), key, 23)
	if err != nil {
		t.Fatalf("confirming the read: %v", err)
	}
	if !confirmed {
		t.Fatal("the read was not confirmed through the newest message")
	}
	after, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != 1 {
		t.Fatalf("%d dialogs after the read", len(after))
	}
	if after[0].Unread != 0 || after[0].UnreadMentions != 0 {
		t.Fatalf("after reading a busy chat: unread %d mentions %d, want 0 and 0",
			after[0].Unread, after[0].UnreadMentions)
	}

	// The dialog page that was in flight while all this happened arrives late:
	// it was fetched at unread 4 with the cursor at 12, so it knows nothing
	// about the read and must not put the badge back.
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 4, UnreadMentions: 1, TopMessage: 20, OrderTS: 40, ReadInbox: 12}); err != nil {
		t.Fatal(err)
	}
	reloaded, err := st.Dialogs()
	if err != nil {
		t.Fatalf("re-reading the row: %v", err)
	}
	if len(reloaded) != 1 {
		t.Fatalf("%d dialogs after the late page", len(reloaded))
	}
	if reloaded[0].Unread != 0 || reloaded[0].UnreadMentions != 0 {
		t.Fatalf("after a late page and a reload: unread %d mentions %d, want 0 and 0",
			reloaded[0].Unread, reloaded[0].UnreadMentions)
	}
}

// The other half of the same report, and the one that made the badge look
// frozen: a read_inbox left far past the repair bound by an older build made
// every read update for that chat be ignored, so the count never moved no
// matter how many times the chat was opened. The read must repair the cursor
// and take the count with it.
func TestAReadRepairsACursorLeftPastTheBoundAndClearsTheCount(t *testing.T) {
	st := openTest(t)
	const key = "user:9"
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 5, UnreadMentions: 2, TopMessage: 10, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	// What an older build left behind: a stand-in id in read_inbox.
	if _, err := st.db.Exec(`UPDATE dialogs SET read_inbox = 9999999999999 WHERE peer_key = ?`, key); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogReadInbox(key, 10, 0); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("%d dialogs", len(rows))
	}
	if rows[0].Unread != 0 || rows[0].UnreadMentions != 0 {
		t.Fatalf("after a read over a poisoned cursor: unread %d mentions %d, want 0 and 0",
			rows[0].Unread, rows[0].UnreadMentions)
	}
	if rows[0].ReadInbox != 10 {
		t.Fatalf("read_inbox after the read: %d, want 10", rows[0].ReadInbox)
	}
}
