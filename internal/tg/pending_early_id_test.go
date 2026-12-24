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

// Exercise both actual send-reply envelopes. A mapping for a different random
// id is not interchangeable even if its message is in the same chat.
func TestSendReplyIDRequiresExactRandomID(t *testing.T) {
	const own int64 = 4242
	const other int64 = 4343
	id := func(random int64, real int) tg.UpdateClass {
		return &tg.UpdateMessageID{RandomID: random, ID: real}
	}
	cases := []struct {
		name string
		rows []tg.UpdateClass
		want int
	}{
		{"other first", []tg.UpdateClass{id(other, 808), id(own, 909)}, 909},
		{"own first", []tg.UpdateClass{id(own, 909), id(other, 808)}, 909},
		{"other only", []tg.UpdateClass{id(other, 808)}, 0},
		{"zero id", []tg.UpdateClass{id(own, 0)}, 0},
		{"same mapping repeated", []tg.UpdateClass{id(own, 909), id(own, 909)}, 909},
		{"conflicting mapping", []tg.UpdateClass{id(own, 909), id(own, 910)}, 0},
		{"nil mapping", []tg.UpdateClass{(*tg.UpdateMessageID)(nil), id(own, 909)}, 909},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, reply := range []tg.UpdatesClass{
				&tg.Updates{Updates: tc.rows},
				&tg.UpdatesCombined{Updates: tc.rows},
			} {
				m := &Manager{}
				m.rememberSendReplyID(reply, own)
				if got := m.earlyIDs[own]; got != tc.want {
					t.Fatalf("%T: got %d, want %d", reply, got, tc.want)
				}
				if _, ok := m.earlyIDs[other]; ok {
					t.Fatal("remembered another send's id")
				}
			}
		})
	}
	if got := messageIDFromUpdates(&tg.Updates{Updates: []tg.UpdateClass{id(0, 7)}}, 0); got != 0 {
		t.Fatal("correlated zero random id")
	}
	for _, reply := range []tg.UpdatesClass{nil, (*tg.Updates)(nil), (*tg.UpdatesCombined)(nil)} {
		if got := messageIDFromUpdates(reply, own); got != 0 {
			t.Fatalf("%T: nil reply returned %d", reply, got)
		}
	}
}

func TestIDOnlyReplyRemovalDoesNotSuppressAnotherSend(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st, hub: NewHub()}
	const own int64 = 4242
	const other int64 = 4343
	m.rememberSendReplyID(&tg.UpdatesCombined{Updates: []tg.UpdateClass{
		&tg.UpdateMessageID{RandomID: other, ID: 808},
		&tg.UpdateMessageID{RandomID: own, ID: 909},
	}}, own)
	sm := m.standInMessage("user:1", own, "same text", "", "", 0)
	if err := m.removeStandInHere(sm.PeerKey, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	if _, drop, err := m.matchStandIn(sm.PeerKey, sm.Text, sm.TS, 808); err != nil || drop {
		t.Fatalf("another send was suppressed: drop=%v err=%v", drop, err)
	}
	if _, drop, err := m.matchStandIn(sm.PeerKey, sm.Text, sm.TS, 909); err != nil || !drop {
		t.Fatalf("exact removed send was not suppressed: drop=%v err=%v", drop, err)
	}
}
