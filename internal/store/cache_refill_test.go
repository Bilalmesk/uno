package store

import (
	"path/filepath"
	"testing"
)

func TestRefillGenerationTracksOnlyKnownAutoDeleteForThisStore(t *testing.T) {
	p := t.TempDir()
	first, err := Open(filepath.Join(p, "first.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	second, err := Open(filepath.Join(p, "second.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	start := first.CollectRefillEpoch()
	other := second.CollectRefillEpoch()
	for _, msg := range []Message{
		{PeerKey: "user:9", MsgID: 2, Text: "known", AutoDelete: true},
		{PeerKey: "user:9", MsgID: 3, Text: "ordinary"},
		{PeerKey: "channel:9", MsgID: 2, Text: "same-id channel"},
	} {
		if err := first.UpsertMessage(msg); err != nil {
			t.Fatal(err)
		}
	}
	if err := first.DeleteCommonMessages([]int{3}); err != nil {
		t.Fatal(err)
	}
	if got := first.CollectRefillEpoch(); got != start {
		t.Fatal("ordinary confirmed deletion changed the generation")
	}
	if err := first.DeleteCommonMessages([]int{2}); err != nil {
		t.Fatal(err)
	}
	if got := first.CollectRefillEpoch(); got == start {
		t.Fatal("known off-path auto-delete did not invalidate its old refills")
	}
	if _, err := first.GetMessage("channel:9", 2); err != nil {
		t.Fatal("common ID affected channel row")
	}
	// A page that started before that removal is applied, and the removed row is
	// skipped by identity: one chat's timer must not throw away a page that
	// never touched that message.
	applied := false
	if ok, err := first.ApplyRefillIfCurrent(start, func(write func(Message) error) error {
		applied = true
		if err := write(Message{PeerKey: "user:9", MsgID: 2, Text: "resurrected", AutoDelete: true}); err != nil {
			return err
		}
		return write(Message{PeerKey: "user:9", MsgID: 4, Text: "ordinary page row"})
	}); !ok || err != nil {
		t.Fatalf("dated refill ok=%v err=%v", ok, err)
	}
	if !applied {
		t.Fatal("a page that only lost one row was rejected")
	}
	if _, err := first.GetMessage("user:9", 2); err == nil {
		t.Fatal("a removed auto-delete row came back through a stale page")
	}
	if msg, err := first.GetMessage("user:9", 4); err != nil || msg.Text != "ordinary page row" {
		t.Fatalf("the rest of the page did not apply: %+v %v", msg, err)
	}
	if ok, err := second.ApplyRefillIfCurrent(other, func(write func(Message) error) error { return nil }); !ok || err != nil {
		t.Fatalf("separate store was incorrectly fenced: ok=%v err=%v", ok, err)
	}
	if ok, err := first.ApplyRefillIfCurrent(first.CollectRefillEpoch(), func(write func(Message) error) error { return nil }); !ok || err != nil {
		t.Fatalf("fresh request didn't resume normally: ok=%v err=%v", ok, err)
	}
	// A load can discover the timer while applying its own reply. After it
	// removes a formerly kept row, even a later duplicate in that same
	// reply cannot insert the row again.
	row := Message{PeerKey: "user:9", MsgID: 16, Text: "synthetic late proof"}
	if err := first.UpsertMessage(row); err != nil {
		t.Fatal(err)
	}
	if kept, err := first.MarkDeleted(row.PeerKey, row.MsgID, 100); err != nil || !kept {
		t.Fatalf("ordinary keep: %v, %v", kept, err)
	}
	if ok, err := first.ApplyRefillIfCurrent(first.CollectRefillEpoch(), func(write func(Message) error) error {
		row.AutoDelete = true
		if err := write(row); err != nil {
			return err
		}
		row.AutoDelete = false
		return write(row)
	}); !ok || err != nil {
		// The page applies; the property is that the row it learned a timer for
		// does not survive, which is asserted next.
		t.Fatalf("reply did not apply: ok=%v err=%v", ok, err)
	}
	if _, err := first.GetMessage(row.PeerKey, row.MsgID); err == nil {
		t.Fatal("later duplicate restored the removed row")
	}
}

// A page older than the removal record is rejected outright, not applied in
// part: past that point the store can no longer say which rows the page would
// resurrect, and a guarantee that weakens quietly is not a guarantee.
func TestRefillOlderThanTheRemovalRecordIsRejected(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ring.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	start := st.CollectRefillEpoch()
	for i := 0; i < maxAutoDeleteRemovals+1; i++ {
		peer := "user:1"
		if err := st.UpsertMessage(Message{PeerKey: peer, MsgID: i + 1, Text: "timed", AutoDelete: true}); err != nil {
			t.Fatal(err)
		}
		if err := st.DeleteMessage(peer, i+1); err != nil {
			t.Fatal(err)
		}
	}
	if got := len(st.removals); got > maxAutoDeleteRemovals {
		t.Fatalf("the removal record grew to %d entries, past its bound", got)
	}
	if ok, err := st.ApplyRefillIfCurrent(start, func(write func(Message) error) error {
		t.Fatal("a page older than the record was applied")
		return nil
	}); ok || err != nil {
		t.Fatalf("an unreadably old page was accepted: ok=%v err=%v", ok, err)
	}
	// One generation inside the record still applies.
	recent := st.CollectRefillEpoch()
	if err := st.UpsertMessage(Message{PeerKey: "user:2", MsgID: 5000, Text: "timed", AutoDelete: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMessage("user:2", 5000); err != nil {
		t.Fatal(err)
	}
	if ok, err := st.ApplyRefillIfCurrent(recent, func(write func(Message) error) error {
		return write(Message{PeerKey: "user:3", MsgID: 7, Text: "page row"})
	}); !ok || err != nil {
		t.Fatalf("a page inside the record was rejected: ok=%v err=%v", ok, err)
	}
}

// A caller that builds its own page from the answer has to know which rows the
// store admitted: the guarded writer skips a row removed since the page started,
// and that row must not come back as part of the page.
func TestRefillWriterSaysWhetherItAdmittedTheRow(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "admitted.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	epoch := st.CollectRefillEpoch()
	if err := st.UpsertMessage(Message{PeerKey: "user:9", MsgID: 2, Text: "timed out", AutoDelete: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteCommonMessages([]int{2}); err != nil {
		t.Fatal(err)
	}
	var admitted, refused bool
	ok, err := st.ApplyRefillIfCurrentAdmitted(epoch, func(write func(Message) (bool, error)) error {
		var err error
		admitted, err = write(Message{PeerKey: "user:9", MsgID: 4, Text: "ordinary page row"})
		if err != nil {
			return err
		}
		refused, err = write(Message{PeerKey: "user:9", MsgID: 2, Text: "resurrected", AutoDelete: true})
		return err
	})
	if !ok || err != nil {
		t.Fatalf("page ok=%v err=%v", ok, err)
	}
	if !admitted {
		t.Fatal("a row the store wrote was reported as refused")
	}
	if refused {
		t.Fatal("a row removed since the page started was reported as written")
	}
	if _, err := st.GetMessage("user:9", 2); err == nil {
		t.Fatal("the refused row reached the store")
	}
}
