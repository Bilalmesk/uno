package store

import "testing"

// Proof only: Telegram may reveal a media expiry timer in a subsequent
// full copy after a partial copy was already marked deleted locally.
func TestLateMediaTTLRemovesAlreadyKeptRow(t *testing.T) {
	for _, ttl := range []int{0, 15} {
		st := keepStore(t)
		peer := "user:1"
		id := 991 + ttl
		kept := Message{PeerKey: peer, MsgID: id, TS: 100, Text: "DUMMY-CAPTION", Deleted: true, DeletedAt: 200}
		if err := st.UpsertMessage(kept); err != nil {
			t.Fatal(err)
		}
		if err := st.UpsertDialog(Dialog{PeerKey: peer, TopMessage: id, PinnedMessage: id}); err != nil {
			t.Fatal(err)
		}
		// Full ordinary server row, not marked Deleted, newly supplies a timer.
		removed, err := st.UpsertMessageWithRemoval(Message{PeerKey: peer, MsgID: id, TS: 100, Text: "DUMMY-CAPTION", TTL: ttl})
		if err != nil {
			t.Fatal(err)
		}
		row, readErr := st.GetMessage(peer, id)
		var pinned, indexed int
		if err := st.db.QueryRow(`SELECT pinned_message FROM dialogs WHERE peer_key = ?`, peer).Scan(&pinned); err != nil {
			t.Fatal(err)
		}
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, peer, id).Scan(&indexed); err != nil {
			t.Fatal(err)
		}
		t.Logf("ttl=%d removed=%t row_present=%t kept=%t indexed=%d pinned=%d", ttl, removed, readErr == nil, row.Deleted, indexed, pinned)
		if ttl == 0 {
			if removed || readErr != nil || !row.Deleted || indexed != 1 || pinned != id {
				t.Fatal("ordinary kept control changed")
			}
		} else if !removed || readErr == nil || indexed != 0 || pinned != 0 {
			t.Fatal("late media TTL left an already-kept row or reference")
		}
	}
}
