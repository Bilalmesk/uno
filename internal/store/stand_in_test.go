package store

import (
	"path/filepath"
	"testing"
	"time"
)

// A message this machine wrote before Telegram gave it an id cannot be matched
// to Telegram's copy after a restart: the map that matched them is in memory.
// The leftovers have to go, or the chat shows the message twice and nothing can
// delete the copy, because its id is not one Telegram knows.
func TestPurgeStandInsDropsWhatAPreviousRunLeft(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	const base = 1_000_000_000_000
	rows := []Message{
		{PeerKey: "user:1", MsgID: 12, Text: "the real copy", TS: 100},
		{PeerKey: "user:1", MsgID: base + 4, Text: "sent before the id came", TS: 101},
		{PeerKey: "channel:7", MsgID: base + 5, Text: "sent before the id came", TS: 102},
	}
	for _, m := range rows {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}

	left, err := st.PurgeStandIns(base)
	if err != nil {
		t.Fatal(err)
	}
	if len(left["user:1"]) != 1 || left["user:1"][0] != base+4 ||
		len(left["channel:7"]) != 1 || left["channel:7"][0] != base+5 || len(left) != 2 {
		t.Fatalf("the leftovers have to come back with their chat, got %+v", left)
	}

	if _, err := st.GetMessage("user:1", 12); err != nil {
		t.Fatalf("the real message is not a stand-in: %v", err)
	}
	for _, gone := range []struct {
		peer string
		id   int
	}{{"user:1", base + 4}, {"channel:7", base + 5}} {
		if _, err := st.GetMessage(gone.peer, gone.id); err == nil {
			t.Fatalf("a stand-in survived the purge: %s %d", gone.peer, gone.id)
		}
	}
	hits, err := st.SearchPeer("sent", "user:1", 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, hit := range hits {
		if hit.MsgID >= base {
			t.Fatalf("a stand-in is still in the search index: %+v", hit)
		}
	}

	// A second run finds nothing left to do.
	again, err := st.PurgeStandIns(base)
	if err != nil || len(again) != 0 {
		t.Fatalf("nothing is left the second time, got %+v err=%v", again, err)
	}
}

// The removal of a stand-in is keyed on the exact id Telegram reported for that
// send and on nothing else. Two sends with the same text a second apart cannot be
// told apart by their text, so a removal never matches on it: a message that
// reappears is visible, and a message hidden that the reader kept is not.
func TestStandInRemovalIsKeyedOnTheExactID(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if err := st.RecordStandInRemoval("user:4", "OK", 1000, 41); err != nil {
		t.Fatal(err)
	}
	// Another send with the same text and a nearby time is not this message.
	if got, err := st.TakeStandInRemoval("user:4", 42); err != nil || got {
		t.Fatalf("another id matched the removal: %t %v", got, err)
	}
	if got, err := st.TakeStandInRemoval("user:4", 41); err != nil || !got {
		t.Fatalf("the removed message's own copy did not match: %t %v", got, err)
	}
	// Consumed once, so a later copy is not swallowed.
	if got, err := st.TakeStandInRemoval("user:4", 41); err != nil || got {
		t.Fatalf("the removal was not consumed: %t %v", got, err)
	}

	// A removal recorded before the id arrived suppresses nothing until the id
	// is written into it, and then suppresses exactly that id.
	if err := st.RecordStandInRemoval("user:4", "", 2000, 0); err != nil {
		t.Fatal(err)
	}
	if got, err := st.TakeStandInRemoval("user:4", 51); err != nil || got {
		t.Fatalf("a removal with no id suppressed a copy: %t %v", got, err)
	}
	upgraded, err := st.UpgradeStandInRemoval("user:4", "", 2000, 51)
	if err != nil || !upgraded {
		t.Fatalf("the record was not upgraded: %t %v", upgraded, err)
	}
	if got, err := st.TakeStandInRemoval("user:4", 51); err != nil || !got {
		t.Fatalf("the upgraded record did not match: %t %v", got, err)
	}
	// Two removals of the same text in the same second, both ids arriving: one
	// id-less record cannot serve both, so the second id gets its own row and
	// neither id is lost.
	if err := st.RecordStandInRemoval("user:4", "kept", 3000, 0); err != nil {
		t.Fatal(err)
	}
	if upgraded, err := st.UpgradeStandInRemoval("user:4", "kept", 3000, 61); err != nil || !upgraded {
		t.Fatalf("the first id was not recorded: %t %v", upgraded, err)
	}
	if upgraded, err := st.UpgradeStandInRemoval("user:4", "kept", 3000, 62); err != nil || !upgraded {
		t.Fatalf("the second id was not recorded: %t %v", upgraded, err)
	}
	for _, id := range []int{61, 62} {
		if got, err := st.TakeStandInRemoval("user:4", id); err != nil || !got {
			t.Fatalf("id %d was lost: %t %v", id, got, err)
		}
	}

	// Two removals of the same text in the same second are two records once
	// their ids are known, and neither erases the other.
	if err := st.RecordStandInRemoval("user:8", "OK", 5000, 71); err != nil {
		t.Fatal(err)
	}
	if err := st.RecordStandInRemoval("user:8", "OK", 5000, 72); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int{71, 72} {
		if got, err := st.TakeStandInRemoval("user:8", id); err != nil || !got {
			t.Fatalf("removal %d was lost to the other in the same second: %t %v", id, got, err)
		}
	}
	// The same id recorded against a different text or time is a no-op, not a
	// failed delete: the send's removal is already recorded.
	if err := st.RecordStandInRemoval("user:9", "before the edit", 7000, 91); err != nil {
		t.Fatal(err)
	}
	if err := st.RecordStandInRemoval("user:9", "after the edit", 7001, 91); err != nil {
		t.Fatalf("a second removal of the same send failed: %v", err)
	}
	if got, err := st.TakeStandInRemoval("user:9", 91); err != nil || !got {
		t.Fatalf("the removal was lost: %t %v", got, err)
	}

	// A removal recorded with no id never overwrites a record that has one.
	if err := st.RecordStandInRemoval("user:8", "later", 6000, 81); err != nil {
		t.Fatal(err)
	}
	if err := st.RecordStandInRemoval("user:8", "later", 6000, 0); err != nil {
		t.Fatal(err)
	}
	if got, err := st.TakeStandInRemoval("user:8", 81); err != nil || !got {
		t.Fatalf("an id-less record erased a known id: %t %v", got, err)
	}

	// Old records go, so a chat watched for months does not accumulate them -
	// including the ones whose id never arrived.
	if _, err := st.db.Exec(`INSERT INTO stand_in_removals (peer_key, text, ts, real_id, removed_at) VALUES ('user:6', 'old', 10, 0, ?)`,
		time.Now().Add(-48*time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if err := st.PruneStandInRemovals(time.Now().Add(-time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM stand_in_removals WHERE peer_key = 'user:6'`).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Fatalf("a pruned record survived: %d", left)
	}
}

func TestStandInRemovalRollsBackRowIndexPinAndMarker(t *testing.T) {
	st, err := Open(t.TempDir() + "/atomic.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const id = 1000000000001
	const peer = "user:4"
	for _, key := range []string{peer, "user:5"} {
		if err := st.UpsertMessage(Message{PeerKey: key, MsgID: id, Text: "uniqueneedle", TS: 1000}); err != nil {
			t.Fatal(err)
		}
		if err := st.UpsertDialog(Dialog{PeerKey: key, TopMessage: id, PinnedMessage: id}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.db.Exec(`CREATE TRIGGER fail_stand_in_pin BEFORE UPDATE OF pinned_message ON dialogs
		WHEN OLD.peer_key = 'user:4' AND NEW.pinned_message = 0
		BEGIN SELECT RAISE(ABORT,'synthetic pin refusal'); END`); err != nil {
		t.Fatal(err)
	}
	if err := st.RemoveStandInHere(peer, "uniqueneedle", 1000, id, 91); err == nil {
		t.Fatal("injected pin failure reported success")
	}
	assertState := func(key string, wantPresent bool) {
		t.Helper()
		_, err := st.GetMessage(key, id)
		if (err == nil) != wantPresent {
			t.Fatalf("row presence for %s: %v", key, err)
		}
		var indexCount, pinned int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, key, id).Scan(&indexCount); err != nil || (indexCount == 1) != wantPresent {
			t.Fatalf("index presence for %s: %d %v", key, indexCount, err)
		}
		if err := st.db.QueryRow(`SELECT pinned_message FROM dialogs WHERE peer_key = ?`, key).Scan(&pinned); err != nil || (pinned == id) != wantPresent {
			t.Fatalf("pin presence for %s: %d %v", key, pinned, err)
		}
	}
	assertState(peer, true)
	assertState("user:5", true)
	if got, err := st.TakeStandInRemoval(peer, 91); err != nil || got {
		t.Fatalf("failed transaction left a suppression marker: %t %v", got, err)
	}
	if _, err := st.db.Exec("DROP TRIGGER fail_stand_in_pin"); err != nil {
		t.Fatal(err)
	}
	if err := st.RemoveStandInHere(peer, "uniqueneedle", 1000, id, 91); err != nil {
		t.Fatal(err)
	}
	assertState(peer, false)
	assertState("user:5", true)
	if got, err := st.TakeStandInRemoval("user:5", 91); err != nil || got {
		t.Fatalf("marker crossed peer boundary: %t %v", got, err)
	}
	if got, err := st.TakeStandInRemoval(peer, 91); err != nil || !got {
		t.Fatalf("successful retry did not commit marker: %t %v", got, err)
	}
}
