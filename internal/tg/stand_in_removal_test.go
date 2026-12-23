package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// registerStandIn puts a send on screen the way a send that came back without
// its message does, and returns the local row's id.
func registerStandIn(t *testing.T, m *Manager, randomID int64, peerKey, text string, ts int64) int {
	t.Helper()
	id := synthBase + int(randomID%1_000_000_000)
	if err := m.st.UpsertMessage(store.Message{
		PeerKey: peerKey, MsgID: id, Text: text, TS: ts, Out: true,
	}); err != nil {
		t.Fatal(err)
	}
	m.synthMu.Lock()
	if m.synth == nil {
		m.synth = map[int64]standIn{}
	}
	m.synth[randomID] = standIn{PeerKey: peerKey, Text: text, TS: ts, MsgID: id}
	m.synthMu.Unlock()
	return id
}

// idFor ties a send to the id Telegram gave it, the way the update stream does.
func idFor(t *testing.T, m *Manager, randomID int64, realID int) {
	t.Helper()
	if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: realID}); err != nil {
		t.Fatalf("updateMessageID: %v", err)
	}
}

// deliver hands the manager Telegram's copy of an outgoing message.
func deliver(t *testing.T, m *Manager, peerKey string, id int, text string, date int) {
	t.Helper()
	if peerKey != "user:4" {
		t.Fatalf("this fixture delivers to user:4, not %s", peerKey)
	}
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, &tg.Message{
		ID: id, PeerID: &tg.PeerUser{UserID: 4}, Message: text, Date: date, Out: true,
	}); err != nil {
		t.Fatalf("the arriving copy reported %v", err)
	}
}

func standInManagerFor(t *testing.T) *Manager {
	t.Helper()
	return deleteManager(t)
}

// Two sends in the same chat with the same text a second apart: removing the
// first must drop the first copy and keep the second. A text-and-time match
// cannot tell them apart, which is why the removal is keyed on the id Telegram
// reported for that send.
func TestTwoIdenticalSendsInTheWindowAreToldApartByTheirIDs(t *testing.T) {
	for _, order := range []struct {
		name      string
		firstCopy int
	}{
		{"the removed copy arrives first", 41},
		{"the kept copy arrives first", 42},
	} {
		t.Run(order.name, func(t *testing.T) {
			m := standInManagerFor(t)
			const text = "OK"
			removed := registerStandIn(t, m, 101, "user:4", text, 1000)
			kept := registerStandIn(t, m, 102, "user:4", text, 1002)
			if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{removed}, false); err != nil {
				t.Fatalf("removing the first send reported %v", err)
			}
			idFor(t, m, 101, 41)
			idFor(t, m, 102, 42)

			first, second := 41, 42
			firstText := text
			if order.firstCopy == 42 {
				first, second = 42, 41
			}
			deliver(t, m, "user:4", first, firstText, 1000)
			deliver(t, m, "user:4", second, firstText, 1002)

			if isCached(t, m, "user:4", 41) {
				t.Fatal("the copy of the removed send was stored, so the message came back")
			}
			if !isCached(t, m, "user:4", 42) {
				t.Fatal("the copy of the send the reader kept was dropped")
			}
			if isCached(t, m, "user:4", kept) {
				t.Fatal("the kept send's stand-in row is still beside its copy")
			}
		})
	}
}

// Two sends of the same text in the same second, both removed, both ids
// arriving: both copies are dropped, and the second removal does not erase the
// id the first already had. The id is part of the record's key for exactly this.
func TestTwoRemovalsInTheSameSecondBothStick(t *testing.T) {
	m := standInManagerFor(t)
	const text = "OK"
	first := registerStandIn(t, m, 111, "user:4", text, 1000)
	second := registerStandIn(t, m, 112, "user:4", text, 1000)
	// A third identical send that nobody removed: the control that proves the
	// fixture can show the stored case beside the dropped ones.
	registerStandIn(t, m, 113, "user:4", text, 1000)
	if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{first, second}, false); err != nil {
		t.Fatalf("removing both sends reported %v", err)
	}
	idFor(t, m, 111, 43)
	idFor(t, m, 112, 44)
	idFor(t, m, 113, 45)

	deliver(t, m, "user:4", 43, text, 1000)
	deliver(t, m, "user:4", 44, text, 1000)
	deliver(t, m, "user:4", 45, text, 1000)
	if isCached(t, m, "user:4", 43) {
		t.Fatal("the first removed copy was stored: its id was erased by the second removal")
	}
	if isCached(t, m, "user:4", 44) {
		t.Fatal("the second removed copy was stored")
	}
	if !isCached(t, m, "user:4", 45) {
		t.Fatal("the copy of a send nobody removed was dropped")
	}
}

// The same rule with empty captions, which is what two file sends look like.
func TestTwoCaptionlessSendsAreToldApartByTheirIDs(t *testing.T) {
	m := standInManagerFor(t)
	removed := registerStandIn(t, m, 201, "user:4", "", 1000)
	registerStandIn(t, m, 202, "user:4", "", 1001)
	if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{removed}, false); err != nil {
		t.Fatal(err)
	}
	idFor(t, m, 201, 51)
	idFor(t, m, 202, 52)
	deliver(t, m, "user:4", 51, "", 1000)
	deliver(t, m, "user:4", 52, "", 1001)
	if isCached(t, m, "user:4", 51) {
		t.Fatal("the removed file came back")
	}
	if !isCached(t, m, "user:4", 52) {
		t.Fatal("the kept file was dropped")
	}
}

// A restart empties the map that ties a send to its id, so the removal has to be
// in the store, keyed on the same exact id.
func TestARemovalWithAKnownIDSurvivesARestart(t *testing.T) {
	m := standInManagerFor(t)
	id := registerStandIn(t, m, 301, "user:4", "sent before the id came", 1000)
	idFor(t, m, 301, 61)
	if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{id}, false); err != nil {
		t.Fatal(err)
	}

	restarted := &Manager{st: m.st, hub: NewHub()}
	restarted.purgeStandIns()
	deliver(t, restarted, "user:4", 61, "sent before the id came", 1000)
	if isCached(t, restarted, "user:4", 61) {
		t.Fatal("the copy was stored after a restart, so the removal was undone")
	}
}

// When Telegram never reports the id, nothing can be suppressed: the copy is
// stored and the message comes back. That is on purpose - a message reappearing
// is a bug the reader can see, while a message hidden that they never deleted is
// data loss they cannot see at all.
func TestARemovalWithNoIDLetsTheCopyComeBack(t *testing.T) {
	m := standInManagerFor(t)
	id := registerStandIn(t, m, 401, "user:4", "sent before the id came", 1000)
	if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{id}, false); err != nil {
		t.Fatal(err)
	}
	if isCached(t, m, "user:4", id) {
		t.Fatal("the row the reader removed is still on screen")
	}
	// No updateMessageID ever arrives for this send.
	deliver(t, m, "user:4", 71, "sent before the id came", 1000)
	if !isCached(t, m, "user:4", 71) {
		t.Fatal("the copy was swallowed by a removal that has no id to match")
	}
}

// The ordinary path must be undisturbed by the update now feeding the map: a
// send that was never removed learns its id, and its copy still retires the
// stand-in row so the chat shows one bubble.
func TestAnOrdinarySendStillReconcilesWithItsCopy(t *testing.T) {
	m := standInManagerFor(t)
	id := registerStandIn(t, m, 501, "user:4", "hello there", 1000)
	idFor(t, m, 501, 81)
	deliver(t, m, "user:4", 81, "hello there", 1000)
	if !isCached(t, m, "user:4", 81) {
		t.Fatal("the copy of an ordinary send was not stored")
	}
	if isCached(t, m, "user:4", id) {
		t.Fatal("the stand-in row is still beside its copy")
	}
}

// A removal that cannot be recorded is reported rather than swallowed.
func TestARemovalThatCannotBeRecordedIsReported(t *testing.T) {
	m := standInManagerFor(t)
	id := registerStandIn(t, m, 601, "user:4", "sent before the id came", 1000)
	if err := m.st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{id}, false); err == nil {
		t.Fatal("a removal whose record could not be written reported success")
	}
}

// A delete that removes the stand-in here and then fails on Telegram says what
// happened instead of reporting plain failure or plain success.
func TestAMixedDeleteSaysTheLocalMessageWasRemoved(t *testing.T) {
	m := standInManagerFor(t)
	id := registerStandIn(t, m, 701, "user:4", "sent before the id came", 1000)
	f := &deleteFake{t: t, fail: errors.New("FLOOD_WAIT_5")}
	err := m.deleteMessages(t.Context(), f, "user:4", []int{5, id}, false)
	if err == nil {
		t.Fatal("a delete whose Telegram half failed reported success")
	}
	if !strings.Contains(err.Error(), "removed from this device") {
		t.Fatalf("the error does not say what happened: %v", err)
	}
	if isCached(t, m, "user:4", id) {
		t.Fatal("the stand-in stayed on screen although the error says it was removed")
	}
	if !isCached(t, m, "user:4", 5) {
		t.Fatal("a message Telegram refused to delete was removed locally anyway")
	}
}
