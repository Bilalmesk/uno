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
		PeerKey: peerKey, MsgID: id, TS: int64(1700000100 + id), Text: text,
		SenderKey: "user:1", Out: true,
	})
	if err != nil {
		t.Fatalf("upsert outgoing %d: %v", id, err)
	}
}

// Walking an unread chat records provisional viewport progress only. The
// server-confirmed cursor, the unread count and the manual unread mark are
// untouched: only Telegram's own read update may move those.
func TestProvisionalReadThroughNeverReplacesTheServerUnread(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	// The server says 5 unread, but the cache holds only two of them (101 and
	// 107): a cached-row count would wrongly say 0 or 1 remain.
	putIncoming(t, st, "user:1", 101, "incoming")
	putIncoming(t, st, "user:1", 107, "incoming")
	if err := st.TouchDialog("user:1", 107, 1700001070, 5); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogUnreadMark("user:1", true); err != nil {
		t.Fatal(err)
	}

	changed, provisional, err := st.ProvisionalReadThrough(ctx, "user:1", 103)
	if err != nil || !changed || provisional != 103 {
		t.Fatalf("provisional read: changed=%v provisional=%d err=%v", changed, provisional, err)
	}
	row := dialogRow(t, st, "user:1")
	if row.ReadProvisional != 103 {
		t.Fatalf("provisional floor: %+v", row)
	}
	if row.ReadInbox != 0 || row.Unread != 5 || !row.UnreadMark {
		t.Fatalf("provisional read touched confirmed state: %+v", row)
	}

	// A boundary the reader already passed changes nothing.
	changed, _, err = st.ProvisionalReadThrough(ctx, "user:1", 101)
	if err != nil || changed {
		t.Fatalf("stale boundary: changed=%v err=%v", changed, err)
	}

	// Walking further moves only the provisional floor.
	if _, provisional, err = st.ProvisionalReadThrough(ctx, "user:1", 105); err != nil || provisional != 105 {
		t.Fatalf("further walk: provisional=%d err=%v", provisional, err)
	}
	row = dialogRow(t, st, "user:1")
	if row.ReadProvisional != 105 || row.ReadInbox != 0 || row.Unread != 5 || !row.UnreadMark {
		t.Fatalf("state after further walk: %+v", row)
	}

	// A boundary at the top of the chat is a whole-chat read, not provisional.
	if changed, _, err = st.ProvisionalReadThrough(ctx, "user:1", 107); err != nil || changed {
		t.Fatalf("boundary at the top must be refused: changed=%v err=%v", changed, err)
	}
	if row = dialogRow(t, st, "user:1"); row.ReadProvisional != 105 {
		t.Fatalf("refused boundary changed the provisional floor: %+v", row)
	}
}

// Telegram's authoritative read update sets the cursor and remaining count; a
// delayed or older update must not move either backwards, and it keeps the
// provisional floor at least at the confirmed cursor.
func TestAuthoritativeReadKeepsProvisionalAtLeastTheConfirmedCursor(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	for _, id := range []int{101, 102, 103} {
		putIncoming(t, st, "user:1", id, "incoming")
	}
	if err := st.TouchDialog("user:1", 103, 1700001030, 3); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.ProvisionalReadThrough(ctx, "user:1", 102); err != nil {
		t.Fatal(err)
	}
	// The authoritative update arrives for a boundary past the provisional.
	if err := st.SetDialogReadInbox("user:1", 103, 0); err != nil {
		t.Fatal(err)
	}
	row := dialogRow(t, st, "user:1")
	if row.ReadInbox != 103 || row.Unread != 0 || row.ReadProvisional < 103 {
		t.Fatalf("authoritative read: %+v", row)
	}
	// A delayed older update is refused by the monotonic guard.
	if err := st.SetDialogReadInbox("user:1", 101, 2); err != nil {
		t.Fatal(err)
	}
	if row = dialogRow(t, st, "user:1"); row.ReadInbox != 103 || row.Unread != 0 {
		t.Fatalf("older authoritative update moved the cursor back: %+v", row)
	}
}

// A confirmed whole-chat read keeps the provisional floor at the cursor.
func TestConfirmReadThroughKeepsProvisionalWithTheCursor(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	putIncoming(t, st, "user:1", 201, "incoming")
	putOutgoing(t, st, "user:1", 202, "outgoing")
	if err := st.TouchDialog("user:1", 202, 1700002020, 3); err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.ProvisionalReadThrough(ctx, "user:1", 201); err != nil {
		t.Fatal(err)
	}
	cleared, err := st.ConfirmReadThrough(ctx, "user:1", 202)
	if err != nil || !cleared {
		t.Fatalf("confirm read: cleared=%v err=%v", cleared, err)
	}
	row := dialogRow(t, st, "user:1")
	if row.ReadInbox != 202 || row.Unread != 0 || row.ReadProvisional < 202 {
		t.Fatalf("whole-chat read: %+v", row)
	}
}

// A provisional walk never changes the badge even when the cache holds no
// incoming rows past the old floor at all.
func TestProvisionalReadThroughWithEmptyCachePreservesUnread(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	if err := st.TouchDialog("user:1", 300, 1700003000, 9); err != nil {
		t.Fatal(err)
	}
	if changed, provisional, err := st.ProvisionalReadThrough(ctx, "user:1", 250); err != nil || !changed || provisional != 250 {
		t.Fatalf("provisional on empty cache: changed=%v provisional=%d err=%v", changed, provisional, err)
	}
	row := dialogRow(t, st, "user:1")
	if row.Unread != 9 || row.ReadInbox != 0 || row.UnreadMark {
		t.Fatalf("empty-cache provisional read changed confirmed state: %+v", row)
	}
}

// An unknown chat is refused, not half-applied.
func TestProvisionalReadThroughRefusesUnknownChat(t *testing.T) {
	st := openTest(t)
	ctx := context.Background()
	changed, _, err := st.ProvisionalReadThrough(ctx, "user:9", 10)
	if err != nil || changed {
		t.Fatalf("unknown chat: changed=%v err=%v", changed, err)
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
