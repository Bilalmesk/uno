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

// The removal of a stand-in has to outlive the row and the in-memory map, or a
// restart brings the message back. The record is keyed by what the arriving copy
// can still be recognised by: the chat, the text, and a time close to the local
// row's own clock.
func TestStandInRemovalIsRecordedAndConsumed(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if err := st.RecordStandInRemoval("user:4", "sent before the id came", 1000); err != nil {
		t.Fatal(err)
	}
	// A different chat, a different text, or a copy far outside the window is
	// not the message that was removed.
	for _, miss := range []struct {
		peer, text string
		ts         int64
	}{
		{"user:5", "sent before the id came", 1002},
		{"user:4", "something else", 1002},
		{"user:4", "sent before the id came", 5000},
	} {
		got, err := st.TakeStandInRemoval(miss.peer, miss.text, miss.ts)
		if err != nil || got {
			t.Fatalf("%+v matched a removal it is not: %t %v", miss, got, err)
		}
	}
	// The copy that is the same message matches once, and only once: a record
	// left behind would drop a later message with the same text.
	got, err := st.TakeStandInRemoval("user:4", "sent before the id came", 1003)
	if err != nil || !got {
		t.Fatalf("the copy did not match its removal: %t %v", got, err)
	}
	again, err := st.TakeStandInRemoval("user:4", "sent before the id came", 1003)
	if err != nil || again {
		t.Fatalf("the removal was not consumed: %t %v", again, err)
	}

	// Old records go, so a chat watched for months does not accumulate them.
	// A record made two days ago, which is what an old one looks like.
	if _, err := st.db.Exec(`INSERT INTO stand_in_removals (peer_key, text, ts, removed_at) VALUES ('user:6', 'old', 10, ?)`,
		time.Now().Add(-48*time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if err := st.PruneStandInRemovals(time.Now().Add(-time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	gone, err := st.TakeStandInRemoval("user:6", "old", 10)
	if err != nil || gone {
		t.Fatalf("a pruned record still matched: %t %v", gone, err)
	}
}
