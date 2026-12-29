package store

import "testing"

// A channel gap is recovered by paging history from the channel's top message
// down to the newest message this machine already has. That boundary has to be
// the chat's own newest row: Telegram numbers messages per chat, so a global
// maximum would stop the refetch at another chat's id, and a chat with nothing
// stored must report that instead of handing back zero as if it were a
// message.
func TestNewestMessageIDIsScopedToItsPeer(t *testing.T) {
	st := openTest(t)
	putMessage(t, st, "channel:1", 402, "old")
	putMessage(t, st, "channel:1", 480, "newer")
	putMessage(t, st, "channel:2", 900, "another chat, higher id")

	id, found, err := st.NewestMessageID("channel:1")
	if err != nil {
		t.Fatalf("newest message id: %v", err)
	}
	if !found || id != 480 {
		t.Fatalf("channel:1 newest = %d (found %v), want 480: another chat's id leaked in", id, found)
	}

	id, found, err = st.NewestMessageID("channel:9")
	if err != nil {
		t.Fatalf("newest message id of an empty chat: %v", err)
	}
	if found || id != 0 {
		t.Fatalf("empty chat reported newest = %d (found %v), want not found", id, found)
	}
}
