package store

import (
	"path/filepath"
	"testing"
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
