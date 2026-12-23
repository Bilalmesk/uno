package store

import (
	"context"
	"testing"
)

// A pinned bar points at a message. Clearing the history removes every message,
// so the bar has to go with them; otherwise it stays on a chat with no history
// and opens onto "this message is not in the cache".
func TestClearingHistoryClearsThePinnedBar(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", TopMessage: 42, PinnedMessage: 42, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	if err := st.ClearDialogHistory("user:4"); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("%d dialogs", len(rows))
	}
	if rows[0].PinnedMessage != 0 {
		t.Fatalf("pinned message after clearing the history: %d", rows[0].PinnedMessage)
	}
}

// The same for a message deleted on its own: the pin points at a row that is
// gone.
func TestDeletingThePinnedMessageClearsTheBar(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", TopMessage: 42, PinnedMessage: 42, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMessage("user:4", 42); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].PinnedMessage != 0 {
		t.Fatalf("pinned message after deleting the message: %+v", rows)
	}
}

// A dialog page fetched before a message arrived carries the count it saw. It
// must not reset the badge for a message that is still unread.
func TestASnapshotBehindANewerMessageCannotLowerTheCount(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 1, UnreadMentions: 1, TopMessage: 10, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	if err := st.TouchDialogMention("user:4", 11, 30, 1, 1); err != nil {
		t.Fatal(err)
	}
	// The page that was in flight when 11 arrived.
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 1, UnreadMentions: 1, TopMessage: 10, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("%d dialogs", len(rows))
	}
	if rows[0].Unread != 2 {
		t.Fatalf("unread after a stale snapshot: %d, want 2", rows[0].Unread)
	}
	if rows[0].UnreadMentions != 2 {
		t.Fatalf("mentions after a stale snapshot: %d, want 2", rows[0].UnreadMentions)
	}
}

// A snapshot at the newest message is authoritative and may lower the count,
// which is how a read on another device reaches this cache.
func TestASnapshotAtTheNewestMessageMayLowerTheCount(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 3, TopMessage: 10, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 0, TopMessage: 10, OrderTS: 20, ReadInbox: 10}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Unread != 0 {
		t.Fatalf("unread after a read elsewhere: %+v", rows)
	}
}

// A new message that mentions the reader raises the @ count while the app is
// open, not only at the next whole dialog refresh.
func TestALiveMentionRaisesTheCount(t *testing.T) {
	st := openTest(t)
	if err := st.TouchDialogMention("user:4", 11, 30, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := st.TouchDialogMention("user:4", 12, 40, 1, 1); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].UnreadMentions != 2 || rows[0].Unread != 2 {
		t.Fatalf("after two live mentions: %+v", rows)
	}
	// A message at or behind the confirmed read cursor is not new, so it does
	// not raise the count a second time.
	if err := st.ClearUnread("user:4"); err != nil {
		t.Fatal(err)
	}
	if err := st.TouchDialogMention("user:4", 12, 40, 1, 1); err != nil {
		t.Fatal(err)
	}
	rows, err = st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if rows[0].UnreadMentions != 0 {
		t.Fatalf("a mention behind the read cursor raised the count: %+v", rows)
	}
}

// A person who removes their photo must lose it here too.
func TestARemovedPhotoClearsTheAvatar(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertPeer(Peer{Key: "user:4", Kind: KindUser, ID: 4, Title: "Sam", PhotoID: 7, PhotoDC: 2, PhotoKnown: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(Peer{Key: "user:4", Kind: KindUser, ID: 4, Title: "Sam", PhotoKnown: true}); err != nil {
		t.Fatal(err)
	}
	p, err := st.GetPeer("user:4")
	if err != nil {
		t.Fatal(err)
	}
	if p.PhotoID != 0 || p.PhotoDC != 0 {
		t.Fatalf("photo after it was removed: id %d dc %d", p.PhotoID, p.PhotoDC)
	}
}

// A row that does not state the photo state, such as the UserEmpty Telegram
// sends for someone it is only naming, must not wipe a correct avatar.
func TestARowWithoutThePhotoFieldKeepsTheAvatar(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertPeer(Peer{Key: "user:4", Kind: KindUser, ID: 4, Title: "Sam", PhotoID: 7, PhotoDC: 2, PhotoKnown: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertPeer(Peer{Key: "user:4", Kind: KindUser, ID: 4, Title: "Sam"}); err != nil {
		t.Fatal(err)
	}
	p, err := st.GetPeer("user:4")
	if err != nil {
		t.Fatal(err)
	}
	if p.PhotoID != 7 {
		t.Fatalf("photo after a row with no photo field: %d", p.PhotoID)
	}
}

// Signing out must leave nothing of the account on disk. The Vault index and
// the download queue are that account's private messages too.
func TestSignOutDropsTheVaultIndexAndTheQueue(t *testing.T) {
	st := openTest(t)
	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := st.db.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	mustExec(`INSERT INTO vault_items (peer_key, msg_id, title) VALUES ('channel:9', 12, 'Episode one')`)
	mustExec(`INSERT INTO vault_scans (peer_key, watermark_id) VALUES ('channel:9', 12)`)
	mustExec(`INSERT INTO vault_matches (series_key, tmdb_id) VALUES ('show', 42)`)
	mustExec(`INSERT INTO vault_duplicate_groups (id) VALUES (1)`)
	mustExec(`INSERT INTO vault_duplicate_members (peer_key, msg_id, quality, file_id, size, generation, group_id) VALUES ('channel:9', 12, '1080p', 1, 10, 0, 1)`)
	mustExec(`INSERT INTO downloads (media_id) VALUES ('m1')`)

	if err := st.WipeAccount(); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"vault_items", "vault_scans", "vault_matches", "vault_duplicate_groups", "vault_duplicate_members", "downloads"} {
		var n int
		if err := st.db.QueryRow(`SELECT count(*) FROM ` + table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 {
			t.Fatalf("%s still holds %d rows after signing out", table, n)
		}
	}
}

// An older build could leave a stand-in id in read_inbox. Every read update for
// that chat was then ignored, because the guard compared against the poisoned
// cursor, so the chat stayed unread until the profile was thrown away.
func TestAReadUpdateRepairsAPoisonedCursor(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertDialog(Dialog{PeerKey: "user:4", Unread: 3, TopMessage: 10, OrderTS: 20}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`UPDATE dialogs SET read_inbox = 9999999999999 WHERE peer_key = 'user:4'`); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogReadInbox("user:4", 10, 0); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].ReadInbox != 10 || rows[0].Unread != 0 {
		t.Fatalf("after the read update: %+v", rows)
	}
}

// A read that lands on a chat must take the count to zero and leave it there.
// The snapshot path had this; the read path did not, and a count that only ever
// came down on a whole dialog refresh is the "unread count does not decrease"
// report. The mention badge is the half that was left standing by a read, so it
// is asserted here with the count, and the row is read back from the store to
// show the zero survives the round trip.
func TestAReadThroughZeroesTheRowAndItStaysZero(t *testing.T) {
	st := openTest(t)
	const key = "user:4"
	if err := st.UpsertDialog(Dialog{PeerKey: key, Unread: 2, UnreadMentions: 1, TopMessage: 11, OrderTS: 30, ReadInbox: 9}); err != nil {
		t.Fatal(err)
	}
	confirmed, err := st.ConfirmReadThrough(context.Background(), key, 11)
	if err != nil {
		t.Fatal(err)
	}
	if !confirmed {
		t.Fatalf("the read did not confirm the row")
	}
	after, err := st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != 1 {
		t.Fatalf("%d dialogs after the read", len(after))
	}
	if after[0].Unread != 0 || after[0].UnreadMentions != 0 {
		t.Fatalf("after a read: unread %d mentions %d, want 0 and 0", after[0].Unread, after[0].UnreadMentions)
	}
	// Read back from the store, the way a reload does: a value that only lived
	// in the response would pass the first check and fail this one.
	again, err := st.Dialogs()
	if err != nil {
		t.Fatalf("re-reading the row: %v", err)
	}
	if len(again) != 1 || again[0].Unread != 0 || again[0].UnreadMentions != 0 {
		t.Fatalf("after re-reading the row: %+v, want unread 0 and mentions 0", again)
	}
}
