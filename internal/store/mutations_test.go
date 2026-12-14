package store

import "testing"

// Telegram numbers messages per chat: two different chats both have a message
// 402. A delete therefore has to name the chat as well as the id, or the same
// number vanishes from every chat at once.
func TestDeleteMessageIsScopedToItsPeer(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 402, "in the DM")
	putMessage(t, st, "user:2", 402, "in the other DM")
	putMessage(t, st, "chat:3", 402, "in the group")

	// DeleteMessage takes only the id today. The fix is to make it take the
	// peer key too; the call below stays on today's signature so the rest of
	// the suite still compiles and the failure is visible at run time.
	if err := st.DeleteMessage("user:1", 402); err != nil {
		t.Fatalf("delete: %v", err)
	}

	if msgs, err := st.Messages("user:1", 0, 10); err != nil || len(msgs) != 0 {
		t.Fatalf("the deleted message is still in user:1 (%d rows, %v)", len(msgs), err)
	}
	if msgs, err := st.Messages("user:2", 0, 10); err != nil || len(msgs) != 1 {
		t.Fatalf("deleting message 402 in user:1 also removed it from user:2: %d rows left, %v", len(msgs), err)
	}
	if msgs, err := st.Messages("chat:3", 0, 10); err != nil || len(msgs) != 1 {
		t.Fatalf("deleting message 402 in user:1 also removed it from chat:3: %d rows left, %v", len(msgs), err)
	}
}

// The search index is keyed by chat and message id too, so a delete that only
// knows the id leaves the other chat's copy findable in search.
func TestDeleteKeepsTheSearchIndexOfOtherPeers(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "user:1", 402, "shared phrase alpha")
	putMessage(t, st, "user:2", 402, "shared phrase alpha")

	if err := st.DeleteMessage("user:1", 402); err != nil {
		t.Fatalf("delete: %v", err)
	}
	hits, err := st.Search("shared phrase", 10)
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(hits) != 1 || hits[0].PeerKey != "user:2" {
		t.Fatalf("after deleting user:1's copy, search returned %d hits %+v; want the user:2 copy only", len(hits), hits)
	}
}

// The unread badge counts messages the other side sent. Your own outgoing
// message is never unread.
func TestUnreadCountsOnlyIncomingMessages(t *testing.T) {
	st := openTest(t)
	if err := st.TouchDialog("user:1", 10, 1000, 0); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if err := st.TouchDialog("user:1", 11, 1010, 1); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if err := st.TouchDialog("user:1", 12, 1020, 1); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if err := st.TouchDialog("user:1", 13, 1030, 0); err != nil {
		t.Fatalf("touch: %v", err)
	}

	got := findDialog(t, st, "user:1")
	if got.Unread != 2 {
		t.Fatalf("unread = %d, want 2 (two incoming messages, one outgoing)", got.Unread)
	}
	if got.TopMessage != 13 {
		t.Fatalf("top_message = %d, want 13", got.TopMessage)
	}
}

// Updates can arrive out of order. A late one must not drag the chat back in
// the list or forget the newest message.
func TestTouchDialogKeepsTheNewestTopMessage(t *testing.T) {
	st := openTest(t)
	if err := st.TouchDialog("user:1", 100, 5000, 0); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if err := st.TouchDialog("user:1", 90, 4000, 0); err != nil {
		t.Fatalf("touch: %v", err)
	}
	got := findDialog(t, st, "user:1")
	if got.TopMessage != 100 {
		t.Fatalf("top_message = %d, want 100", got.TopMessage)
	}
	if got.OrderTS != 5000 {
		t.Fatalf("order_ts = %d, want 5000", got.OrderTS)
	}
}

// Opening a chat clears the badge and remembers how far it was read, which is
// what the "Unread messages" divider is drawn from.
func TestClearUnreadResetsCountAndAdvancesReadInbox(t *testing.T) {
	st := openTest(t)
	if err := st.TouchDialog("user:1", 412, 5000, 1); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if err := st.ClearUnread("user:1"); err != nil {
		t.Fatalf("clear unread: %v", err)
	}
	got := findDialog(t, st, "user:1")
	if got.Unread != 0 {
		t.Fatalf("unread = %d after reading, want 0", got.Unread)
	}
	if got.ReadInbox != 412 {
		t.Fatalf("read_inbox = %d, want 412", got.ReadInbox)
	}
	// Reading a chat twice must not walk the read marker backwards.
	if err := st.TouchDialog("user:1", 400, 4000, 0); err != nil {
		t.Fatalf("touch: %v", err)
	}
	if err := st.ClearUnread("user:1"); err != nil {
		t.Fatalf("clear unread: %v", err)
	}
	if got := findDialog(t, st, "user:1"); got.ReadInbox != 412 {
		t.Fatalf("read_inbox = %d after an out-of-order update, want 412", got.ReadInbox)
	}
}

func TestSetReadOutboxIsMonotonic(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:1", TopMessage: 20}); err != nil {
		t.Fatalf("upsert dialog: %v", err)
	}
	if err := st.SetReadOutbox("user:1", 15); err != nil {
		t.Fatalf("set read outbox: %v", err)
	}
	if err := st.SetReadOutbox("user:1", 12); err != nil {
		t.Fatalf("set read outbox: %v", err)
	}
	if got := findDialog(t, st, "user:1"); got.ReadOutbox != 15 {
		t.Fatalf("read_outbox = %d, want 15", got.ReadOutbox)
	}
}

// A chat-list refresh from Telegram carries the unread count; it must not
// reset the read markers the client already knows.
func TestUpsertDialogKeepsReadMarkersMonotonic(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:1", TopMessage: 20, ReadInbox: 18, ReadOutbox: 17}); err != nil {
		t.Fatalf("upsert dialog: %v", err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: "user:1", TopMessage: 22, ReadInbox: 0, ReadOutbox: 0}); err != nil {
		t.Fatalf("upsert dialog: %v", err)
	}
	got := findDialog(t, st, "user:1")
	if got.ReadInbox != 18 || got.ReadOutbox != 17 {
		t.Fatalf("read markers = %d/%d, want 18/17", got.ReadInbox, got.ReadOutbox)
	}
	if got.TopMessage != 22 {
		t.Fatalf("top_message = %d, want 22", got.TopMessage)
	}
}

func findDialog(t *testing.T, st *Store, peerKey string) Dialog {
	t.Helper()
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatalf("dialogs: %v", err)
	}
	for _, d := range rows {
		if d.PeerKey == peerKey {
			return d
		}
	}
	t.Fatalf("no dialog row for %s", peerKey)
	return Dialog{}
}
