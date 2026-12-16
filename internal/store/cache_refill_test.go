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
	if ok, err := first.ApplyRefillIfCurrent(start, func(write func(Message) error) error { t.Fatal("dated callback executed"); return nil }); ok || err != nil {
		t.Fatalf("dated refill ok=%v err=%v", ok, err)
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
	}); ok || err != nil {
		t.Fatalf("reply survived its own learned expiry: ok=%v err=%v", ok, err)
	}
	if _, err := first.GetMessage(row.PeerKey, row.MsgID); err == nil {
		t.Fatal("later duplicate restored the removed row")
	}
}
