package tg

import (
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// standInManager is a manager holding one outgoing stand-in in a private chat,
// registered the way a send that came back without its message registers it.
func standInManager(t *testing.T, msgID int, text string, ts int64) *Manager {
	t.Helper()
	m := deleteManager(t)
	if err := m.st.UpsertMessage(store.Message{
		PeerKey: "user:4", MsgID: msgID, Text: text, TS: ts, Out: true,
	}); err != nil {
		t.Fatal(err)
	}
	m.synthMu.Lock()
	m.synth = map[int64]standIn{77: {PeerKey: "user:4", Text: text, TS: ts, MsgID: msgID}}
	m.synthMu.Unlock()
	return m
}

// The message a reader removes here must not come back when Telegram's copy
// arrives seconds later. Storing the copy would put back what they deleted, so
// the copy is dropped and nothing is published: one removal, and it sticks.
func TestARemovedStandInDoesNotComeBackWhenTheCopyArrives(t *testing.T) {
	const synth = synthBase + 8
	const text = "sent before the id came"
	m := standInManager(t, synth, text, 1000)
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()

	if err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{synth}, false); err != nil {
		t.Fatalf("removing the stand-in here reported %v", err)
	}
	if isCached(t, m, "user:4", synth) {
		t.Fatal("the stand-in is still on screen after the removal")
	}

	// Telegram's own copy of the same message arrives two seconds later.
	copyMsg := &tg.Message{
		ID: 901, PeerID: &tg.PeerUser{UserID: 4}, Message: text, Date: 1002, Out: true,
	}
	if err := m.onAnyNewMessage(t.Context(), tg.Entities{}, copyMsg); err != nil {
		t.Fatalf("the arriving copy reported %v", err)
	}
	if isCached(t, m, "user:4", 901) {
		t.Fatal("the copy was stored, so the message the reader removed is back")
	}
	for {
		select {
		case ev := <-events:
			if ev.Type == "message" {
				t.Fatalf("the removed message was published again: %+v", ev.Data)
			}
			continue
		default:
		}
		break
	}
}

// A restart empties the map that matched the stand-in to its copy and purges the
// leftover row, so a removal that lived only in memory would be undone by the
// restart: the copy would arrive as an ordinary message and the row would come
// back. The removal is in the store for exactly this.
func TestARemovalSurvivesARestart(t *testing.T) {
	const synth = synthBase + 9
	const text = "sent before the id came"
	first := standInManager(t, synth, text, 1000)
	if err := first.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{synth}, false); err != nil {
		t.Fatalf("removing the stand-in here reported %v", err)
	}

	// The app starts again: the map is empty and the leftovers are purged.
	restarted := &Manager{st: first.st, hub: NewHub()}
	restarted.purgeStandIns()

	copyMsg := &tg.Message{
		ID: 902, PeerID: &tg.PeerUser{UserID: 4}, Message: text, Date: 1001, Out: true,
	}
	if err := restarted.onAnyNewMessage(t.Context(), tg.Entities{}, copyMsg); err != nil {
		t.Fatalf("the arriving copy reported %v", err)
	}
	if isCached(t, restarted, "user:4", 902) {
		t.Fatal("the copy was stored after a restart, so the removal was undone")
	}
	// The record is consumed with the copy, so a later message that happens to
	// carry the same text is not dropped.
	later := &tg.Message{
		ID: 903, PeerID: &tg.PeerUser{UserID: 4}, Message: text, Date: 4000, Out: true,
	}
	if err := restarted.onAnyNewMessage(t.Context(), tg.Entities{}, later); err != nil {
		t.Fatalf("a later message with the same text reported %v", err)
	}
	if !isCached(t, restarted, "user:4", 903) {
		t.Fatal("a later message with the same text was dropped as if it were the removed one")
	}
}

// A store that cannot record the removal has to be reported. Reporting success
// would leave the reader with a message that comes back, and dropping the row
// without the record is the same bug with a delay.
func TestARemovalThatCannotBeRecordedIsReported(t *testing.T) {
	const synth = synthBase + 10
	m := standInManager(t, synth, "sent before the id came", 1000)
	if err := m.st.Close(); err != nil {
		t.Fatal(err)
	}
	err := m.deleteMessages(t.Context(), &deleteFake{t: t}, "user:4", []int{synth}, false)
	if err == nil {
		t.Fatal("a removal whose record could not be written reported success")
	}
}

// A delete that removes the stand-in here and then fails on Telegram has to say
// what happened. A plain failure leaves the reader unsure whether to try again;
// a plain success would claim the other side lost a message it did not.
func TestAMixedDeleteSaysTheLocalMessageWasRemoved(t *testing.T) {
	const synth = synthBase + 11
	m := standInManager(t, synth, "sent before the id came", 1000)
	f := &deleteFake{t: t, fail: errors.New("FLOOD_WAIT_5")}

	err := m.deleteMessages(t.Context(), f, "user:4", []int{5, synth}, false)
	if err == nil {
		t.Fatal("a delete whose Telegram half failed reported success")
	}
	if !strings.Contains(err.Error(), "removed from this device") {
		t.Fatalf("the error does not say what happened: %v", err)
	}
	if isCached(t, m, "user:4", synth) {
		t.Fatal("the stand-in stayed on screen although the error says it was removed")
	}
	if !isCached(t, m, "user:4", 5) {
		t.Fatal("a message Telegram refused to delete was removed locally anyway")
	}
}
