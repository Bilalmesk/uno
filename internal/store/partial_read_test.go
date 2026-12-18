package store

import (
	"context"
	"testing"
)

// putIncoming stores a message the other side sent, the only kind the unread
// badge ever counts.
func putIncoming(t *testing.T, st *Store, peerKey string, id int, text string) {
	t.Helper()
	err := st.UpsertMessage(Message{
		PeerKey: peerKey, MsgID: id, TS: int64(1700000000 + id), Text: text,
		SenderKey: "user:2", Out: false,
	})
	if err != nil {
		t.Fatalf("upsert incoming %d: %v", id, err)
	}
}

// putOutgoing stores a message this account sent: never on the unread badge.
func putOutgoing(t *testing.T, st *Store, peerKey string, id int, text string) {
	t.Helper()
	err := st.UpsertMessage(Message{
		PeerKey: peerKey, MsgID: id, TS: int64(1700000000 + id), Text: text,
		SenderKey: "user:1", Out: true,
	})
	if err != nil {
		t.Fatalf("upsert outgoing %d: %v", id, err)
	}
}

// Opening an unread chat lands the reader on the first unread message. The
// boundary moves and the badge counts only what is left past it; the chat is
// not cleared while newer messages are still unseen.
func TestPartialReadThroughDrainsTheBadge(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	// Five incoming and two outgoing cached messages; the dialog carries an
	// unread count of 5 and a floor at 100.
	for _, id := range []int{101, 102, 103, 105, 107} {
		putIncoming(t, st, "user:1", id, "incoming")
	}
	for _, id := range []int{104, 106} {
		putOutgoing(t, st, "user:1", id, "outgoing")
	}
	if err := st.TouchDialog("user:1", 107, 1700001070, 5); err != nil {
		t.Fatal(err)
	}

	// The reader saw up to 103: two incoming messages (105, 107) remain.
	changed, unread, err := st.PartialReadThrough(ctx, "user:1", 103)
	if err != nil || !changed {
		t.Fatalf("partial read: %v %v", changed, err)
	}
	if unread != 2 {
		t.Fatalf("unread after partial read: %d, want 2", unread)
	}
	row := dialogRow(t, st, "user:1")
	if row.ReadInbox != 103 || row.Unread != 2 || row.TopMessage != 107 {
		t.Fatalf("row after partial read: %+v", row)
	}

	// A boundary the reader already passed changes nothing.
	changed, _, err = st.PartialReadThrough(ctx, "user:1", 101)
	if err != nil || changed {
		t.Fatalf("stale boundary: %v %v", changed, err)
	}

	// Walking to 105 leaves one message on the badge.
	_, unread, err = st.PartialReadThrough(ctx, "user:1", 105)
	if err != nil {
		t.Fatal(err)
	}
	if unread != 1 {
		t.Fatalf("unread near the bottom: %d, want 1", unread)
	}

	// A boundary at the top of the chat is a whole-chat read, not a partial
	// one: it belongs to ConfirmReadThrough and its arrival guards.
	changed, _, err = st.PartialReadThrough(ctx, "user:1", 107)
	if err != nil || changed {
		t.Fatalf("boundary at the top must be refused: %v %v", changed, err)
	}
	row = dialogRow(t, st, "user:1")
	if row.ReadInbox != 105 || row.Unread != 1 {
		t.Fatalf("refused boundary changed state: %+v", row)
	}
}

func dialogRow(t *testing.T, st *Store, key string) Dialog {
	t.Helper()
	dialogs, err := st.Dialogs()
	if err != nil {
		t.Fatalf("dialogs: %v", err)
	}
	for _, d := range dialogs {
		if d.PeerKey == key {
			return d
		}
	}
	t.Fatalf("no dialog row for %s", key)
	return Dialog{}
}

// A deleted incoming message between the old floor and the boundary must not
// sit on the badge: the count is what the reader still has to walk through.
func TestPartialReadThroughSkipsDeletedRows(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	for _, id := range []int{201, 202, 203} {
		putIncoming(t, st, "user:1", id, "incoming")
	}
	if err := st.TouchDialog("user:1", 203, 1700002030, 3); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMessage("user:1", 202); err != nil {
		t.Fatal(err)
	}
	_, unread, err := st.PartialReadThrough(ctx, "user:1", 201)
	if err != nil {
		t.Fatal(err)
	}
	if unread != 1 {
		t.Fatalf("unread counting a deleted row: %d, want 1", unread)
	}
}

// An unknown chat or a boundary above its top is refused, not half-applied.
func TestPartialReadThroughRefusesUnknownChat(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	changed, _, err := st.PartialReadThrough(ctx, "user:9", 10)
	if err != nil || changed {
		t.Fatalf("unknown chat: %v %v", changed, err)
	}
}
