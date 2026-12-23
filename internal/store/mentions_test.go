package store

import (
	"context"
	"testing"
)

// A mention leaves an @ on the row that no read removes, because the three
// functions that clear a read count never touched unread_mentions. This is the
// case that failed first: a chat snapshot with two mentions, then a read to the
// newest message, then the row must carry neither.
func TestReadingAChatClearsItsMentions(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 5, UnreadMentions: 2, TopMessage: 10, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}

	confirmed, err := st.ConfirmReadThrough(context.Background(), "user:4", 10)
	if err != nil {
		t.Fatal(err)
	}
	if !confirmed {
		t.Fatal("the read was not confirmed through the newest message")
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("%d dialogs", len(rows))
	}
	if rows[0].UnreadMentions != 0 {
		t.Fatalf("unread mentions after reading the chat: %d", rows[0].UnreadMentions)
	}
	if rows[0].Unread != 0 {
		t.Fatalf("unread after reading the chat: %d", rows[0].Unread)
	}
}

// The same for the two other paths that clear a read count, so the fix cannot
// be undone by whichever one a later change happens to use.
func TestEveryReadPathClearsMentions(t *testing.T) {
	for _, tc := range []struct {
		name string
		read func(st *Store) error
	}{
		{"ClearUnread", func(st *Store) error { return st.ClearUnread("user:4") }},
		{"SetDialogReadInbox", func(st *Store) error { return st.SetDialogReadInbox("user:4", 10, 0) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st := openTest(t)
			if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 5, UnreadMentions: 3, TopMessage: 10, OrderTS: 20}); err != nil {
				t.Fatal(err)
			}
			if err := tc.read(st); err != nil {
				t.Fatal(err)
			}
			rows, err := st.Dialogs()
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) != 1 || rows[0].UnreadMentions != 0 {
				t.Fatalf("%s left %d mentions", tc.name, rows[0].UnreadMentions)
			}
		})
	}
}
