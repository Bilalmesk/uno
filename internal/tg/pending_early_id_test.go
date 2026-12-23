package tg

import (
	"context"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A send that is still in flight is exactly when an id can arrive with no
// stand-in to attach it to: the update comes through the dispatcher while the
// call is open, and the reply can carry an ID-only message. Losing it means the
// stand-in can never be removed by its identity - only by a guess at its text.
func TestAnEarlyMessageIDIsAttachedToTheStandIn(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: st, hub: NewHub()}

	const randomID, realID = int64(4242), 907
	// The update lands before the send registers anything.
	if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: realID}); err != nil {
		t.Fatalf("early id: %v", err)
	}

	sm := m.standInMessage("user:1", randomID, "hello", "", "", 0)
	m.synthMu.Lock()
	entry, ok := m.synth[randomID]
	_, kept := m.earlyIDs[randomID]
	m.synthMu.Unlock()
	if !ok {
		t.Fatalf("no stand-in was registered for the send")
	}
	if entry.RealID != realID {
		t.Fatalf("the stand-in has id %d, want the id that arrived first (%d)", entry.RealID, realID)
	}
	if kept {
		t.Fatalf("the early id was left behind after it was attached")
	}

	// With the id attached, the reader's removal is recorded against it, so the
	// copy that arrives later is dropped by identity rather than by text.
	if err := m.removeStandInHere("user:1", sm.MsgID); err != nil {
		t.Fatalf("remove: %v", err)
	}
	drop, err := st.TakeStandInRemoval("user:1", realID)
	if err != nil {
		t.Fatalf("take removal: %v", err)
	}
	if !drop {
		t.Fatalf("the removal was not recorded against the id that arrived early")
	}
}

// A removal that cannot be recorded must not leave the entry marked deleted: the
// reader was told it failed, and a live entry that says "deleted" is eligible to
// suppress the real copy of a message that is still on screen.
func TestAFailedRemovalLeavesTheStandInLive(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: st, hub: NewHub()}
	sm := m.standInMessage("user:1", 77, "hello", "", "", 0)

	// Close the store so both durable writes fail.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := m.removeStandInHere("user:1", sm.MsgID); err == nil {
		t.Fatalf("the removal reported success with the store closed")
	}
	m.synthMu.Lock()
	deleted := m.synth[77].Deleted
	m.synthMu.Unlock()
	if deleted {
		t.Fatalf("the entry was marked deleted even though the removal failed")
	}
}
