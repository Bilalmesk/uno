package tg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func keepManager(t *testing.T) (*Manager, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}, st
}

// With the switch off, a delete removes the row, which is what the app did
// before this feature existed.
func TestDeleteWithoutKeepRemovesTheMessage(t *testing.T) {
	m, st := keepManager(t)
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:9", MsgID: 3, TS: 1, Text: "gone"}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 9, []int{3}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage("channel:9", 3); err == nil {
		t.Fatal("the row survived a delete with keeping off")
	}
}

// With it on, the row stays, marked deleted, and its text is still there.
func TestDeleteWithKeepMarksTheMessageAndKeepsItsText(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:9", MsgID: 4, TS: 1, Text: "said then unsaid"}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 9, []int{4}); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:9", 4)
	if err != nil {
		t.Fatalf("the row is gone: %v", err)
	}
	if !got.Deleted || got.Text != "said then unsaid" {
		t.Fatalf("deleted = %v, text = %q", got.Deleted, got.Text)
	}
}

// A private-chat delete names no chat. The chat is found from the cached rows,
// and only when exactly one chat holds that id.
func TestPrivateDeleteFindsItsChatWhenTheIDIsUnambiguous(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "user:7", MsgID: 11, TS: 1, Text: "hello"}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{11}); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("user:7", 11)
	if err != nil || !got.Deleted {
		t.Fatalf("row = %+v, err = %v, want it kept and marked", got, err)
	}

	// The same id in two chats cannot be attributed, so neither is touched.
	if err := st.UpsertMessage(store.Message{PeerKey: "user:8", MsgID: 12, TS: 1, Text: "a"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "user:9", MsgID: 12, TS: 1, Text: "b"}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{12}); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"user:8", "user:9"} {
		if row, err := st.GetMessage(key, 12); err != nil || row.Deleted {
			t.Fatalf("%s: row = %+v, err = %v, want it untouched", key, row, err)
		}
	}
}

// A self-destructing message is never kept, even with the switch on.
func TestDeleteNeverKeepsASelfDestructingMessage(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "channel:9", MsgID: 5, TS: 1, Text: "burns", TTL: 15}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 9, []int{5}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage("channel:9", 5); err == nil {
		t.Fatal("a self-destructing message was kept")
	}
}

func TestKeepIsOffByDefaultAndSurvivesARestart(t *testing.T) {
	m, _ := keepManager(t)
	if got := m.Keep(); got != (KeepSettings{}) {
		t.Fatalf("fresh account has %+v", got)
	}
	want := KeepSettings{KeepDeleted: true, KeepEdits: true}
	if err := m.SetKeep(context.Background(), want); err != nil {
		t.Fatal(err)
	}
	if got := m.Keep(); got != want {
		t.Fatalf("read back %+v, want %+v", got, want)
	}
}

// A delete that cannot be attributed to one chat must still reach the screen as
// a removal, otherwise the chat on screen keeps drawing a message that is gone.
func TestUnattributableDeleteIsStillPublishedAsARemoval(t *testing.T) {
	m, st := keepManager(t)
	events, cancel := m.hub.Subscribe()
	defer cancel()
	if err := st.UpsertMessage(store.Message{PeerKey: "user:8", MsgID: 21, TS: 1, Text: "a"}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertMessage(store.Message{PeerKey: "user:9", MsgID: 21, TS: 1, Text: "b"}); err != nil {
		t.Fatal(err)
	}
	// Keeping is off: the common path removes the rows without a peer lookup.
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{21, 22}); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		data, _ := ev.Data.(map[string]any)
		ids, _ := data["ids"].([]int)
		if ev.Type != "delete" || len(ids) != 2 {
			t.Fatalf("event = %+v, want a delete naming both ids", ev)
		}
		if key, _ := data["peer_key"].(string); key != "" {
			t.Fatalf("peer_key = %q, want empty so the screen clears them", key)
		}
	default:
		t.Fatal("no event was published for an unattributable delete")
	}
}

// With keeping on, an id two chats both hold is not a delete this device
// performs: removing it from the screen would take away a message nobody
// deleted, and the switch promises the opposite.
func TestUnattributableDeleteIsLeftAloneWhenKeeping(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	events, cancel := m.hub.Subscribe()
	defer cancel()
	for _, peer := range []string{"user:8", "user:9"} {
		if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: 41, TS: 1, Text: "kept either way"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{41}); err != nil {
		t.Fatal(err)
	}
	for _, peer := range []string{"user:8", "user:9"} {
		got, err := st.GetMessage(peer, 41)
		if err != nil {
			t.Fatalf("%s lost a message the device could not attribute: %v", peer, err)
		}
		if got.Text != "kept either way" {
			t.Fatalf("%s text = %q", peer, got.Text)
		}
		if got.Deleted {
			t.Fatalf("%s was marked deleted on a guess", peer)
		}
	}
	select {
	case ev := <-events:
		t.Fatalf("an unattributable delete was published while keeping: %+v", ev)
	default:
	}
}

// An id no cached row holds is not an ambiguity: nothing was kept, so the
// removal is the truth and the screen must get it.
func TestCommonDeleteWithNoCachedRowIsStillPublished(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	events, cancel := m.hub.Subscribe()
	defer cancel()
	if err := st.UpsertMessage(store.Message{PeerKey: "user:8", MsgID: 7, TS: 1, Text: "here"}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{404}); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		data, _ := ev.Data.(map[string]any)
		ids, _ := data["ids"].([]int)
		if ev.Type != "delete" || len(ids) != 1 || ids[0] != 404 {
			t.Fatalf("event = %+v, want a removal naming 404", ev)
		}
		if _, kept := data["kept"]; kept {
			t.Fatalf("a removal with nothing kept says it was kept: %+v", data)
		}
	default:
		t.Fatal("a delete for an id no cached row holds was not published")
	}
}

// One batch can hold both shapes: the id this device can attribute is kept and
// reported kept, the ambiguous one is left alone, and the id nothing holds is
// reported gone.
func TestMixedCommonDeleteSeparatesTheThreeAnswers(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	events, cancel := m.hub.Subscribe()
	defer cancel()
	if err := st.UpsertMessage(store.Message{PeerKey: "user:8", MsgID: 51, TS: 1, Text: "one chat holds this"}); err != nil {
		t.Fatal(err)
	}
	for _, peer := range []string{"user:8", "user:9"} {
		if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: 52, TS: 1, Text: "two chats hold this"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{51, 52, 53}); err != nil {
		t.Fatal(err)
	}
	keptEvents := map[int]bool{}
	goneIDs := map[int]bool{}
	for {
		var ev Event
		var ok bool
		select {
		case ev, ok = <-events:
		default:
			ok = false
		}
		if !ok {
			break
		}
		data, _ := ev.Data.(map[string]any)
		ids, _ := data["ids"].([]int)
		if _, kept := data["kept"]; kept {
			for _, id := range ids {
				keptEvents[id] = true
			}
			continue
		}
		for _, id := range ids {
			goneIDs[id] = true
		}
	}
	if !keptEvents[51] {
		t.Fatalf("the attributable id was not reported kept: kept=%v gone=%v", keptEvents, goneIDs)
	}
	if keptEvents[52] || goneIDs[52] {
		t.Fatalf("the ambiguous id was decided anyway: kept=%v gone=%v", keptEvents, goneIDs)
	}
	if !goneIDs[53] {
		t.Fatalf("the id nothing holds was not reported gone: gone=%v", goneIDs)
	}
	if got, err := st.GetMessage("user:8", 51); err != nil || !got.Deleted || got.Text != "one chat holds this" {
		t.Fatalf("the kept row = %+v, %v", got, err)
	}
	for _, peer := range []string{"user:8", "user:9"} {
		got, err := st.GetMessage(peer, 52)
		if err != nil || got.Deleted {
			t.Fatalf("%s ambiguous row = %+v, %v; it must stay unmarked", peer, got, err)
		}
	}
}

// A timed message is never kept, and the removal that follows is not an
// ambiguity: it is the truth about a row the switch deliberately let go.
func TestTimedCommonDeleteIsPublishedNotKept(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	events, cancel := m.hub.Subscribe()
	defer cancel()
	if err := st.UpsertMessage(store.Message{PeerKey: "user:8", MsgID: 61, TS: 1, Text: "ten seconds", TTL: 10}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{61}); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-events:
		data, _ := ev.Data.(map[string]any)
		ids, _ := data["ids"].([]int)
		if ev.Type != "delete" || len(ids) != 1 || ids[0] != 61 {
			t.Fatalf("event = %+v, want a removal naming 61", ev)
		}
		if _, kept := data["kept"]; kept {
			t.Fatalf("a timed message was reported kept: %+v", data)
		}
	default:
		t.Fatal("a timed message's delete was not published")
	}
	if _, err := st.GetMessage("user:8", 61); err == nil {
		t.Fatal("a timed message survived its delete")
	}
}

func TestCommonDeleteWithoutKeepRemovesOnlyTheAffectedCachedMessage(t *testing.T) {
	m, st := keepManager(t)
	for _, peer := range []string{"user:8", "channel:9"} {
		if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: 31, TS: 1, Text: "collision fixture"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{31}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage("user:8", 31); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("private message is still cached after deletion: %v", err)
	}
	if _, err := st.GetMessage("channel:9", 31); err != nil {
		t.Fatalf("same-numbered channel message should stay cached: %v", err)
	}
	hits, err := st.Search("collision fixture", 10)
	if err != nil || len(hits) != 1 || hits[0].PeerKey != "channel:9" {
		t.Fatalf("search after deletion = %+v, %v; want only the channel copy", hits, err)
	}
}

// A message deleted in the seconds before Telegram confirms its id is the case
// people actually hit: they send, regret it, and delete. Keeping deleted
// messages promises the row survives, so it has to survive here too.
func TestStandInRemovedBeforeItsIDIsKeptWhenKeeping(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	sm := m.standInMessage(key, 4242, "said then unsaid", "", "", 0)
	if err := m.removeStandInHere(key, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage(key, sm.MsgID); err == nil {
		t.Fatal("the stand-in row survived its removal")
	}
	// The id arrives after the removal, which upgrades the id-less marker to the
	// exact id: without that the copy could not be suppressed at all, and this
	// branch is never reached. That upgrade is #601's work, not this change's.
	if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: 4242, ID: 900}); err != nil {
		t.Fatal(err)
	}
	// Telegram's copy arrives afterwards, carrying the id the stand-in never had.
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{},
		&tg.Message{PeerID: &tg.PeerUser{UserID: 8}, ID: 900, Date: int(time.Now().Unix()), Out: true, Message: "said then unsaid"}); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(key, 900)
	if err != nil {
		t.Fatalf("the copy was dropped and the message is gone: %v", err)
	}
	if !got.Deleted {
		t.Fatalf("the kept copy is not marked deleted: %+v", got)
	}
	if got.Text != "said then unsaid" {
		t.Fatalf("text = %q", got.Text)
	}
}

// Keeping off: the copy is dropped exactly as before, and the message stays
// gone.
func TestStandInRemovedBeforeItsIDIsDroppedWithoutKeeping(t *testing.T) {
	m, st := keepManager(t)
	const key = "user:8"
	sm := m.standInMessage(key, 4343, "said then unsaid", "", "", 0)
	if err := m.removeStandInHere(key, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: 4343, ID: 901}); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{},
		&tg.Message{PeerID: &tg.PeerUser{UserID: 8}, ID: 901, Date: int(time.Now().Unix()), Out: true, Message: "said then unsaid"}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage(key, 901); err == nil {
		t.Fatal("the copy was stored with keeping off")
	}
}

// The other order: the id arrives first, the stand-in is replaced by the real
// row, and the delete then arrives against that row. Keeping has to be
// consulted on the row that exists, not on the stand-in that no longer does.
func TestDeleteAfterTheIDArrivesKeepsTheRealRow(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	sm := m.standInMessage(key, 4444, "said then unsaid", "", "", 0)
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{},
		&tg.Message{PeerID: &tg.PeerUser{UserID: 8}, ID: 902, Date: int(time.Now().Unix()), Out: true, Message: "said then unsaid"}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage(key, sm.MsgID); err == nil {
		t.Fatal("the stand-in row was not replaced by the real copy")
	}
	if err := m.onAnyDeleteMessages(context.Background(), tg.Entities{}, 0, []int{902}); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(key, 902)
	if err != nil {
		t.Fatalf("the real row was not kept: %v", err)
	}
	if !got.Deleted || got.Text != "said then unsaid" {
		t.Fatalf("row = %+v", got)
	}
}

// keepManagerAt is keepManager with the database path kept, so a test can open a
// second connection and make one write fail on purpose.
func keepManagerAt(t *testing.T) (*Manager, *store.Store, string) {
	t.Helper()
	path := t.TempDir() + "/uno.db"
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}, st, path
}

// refuseTheCopy makes the store reject the row for one message id, the way a
// failing disk or a constraint would. It returns the call that lifts the fault.
func refuseTheCopy(t *testing.T, path string, msgID int) func() {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(fmt.Sprintf(`CREATE TRIGGER stand_in_keep_fault BEFORE INSERT ON messages
WHEN NEW.msg_id = %d BEGIN SELECT RAISE(ABORT, 'keep fault'); END;`, msgID)); err != nil {
		t.Fatal(err)
	}
	return func() {
		if _, err := db.Exec(`DROP TRIGGER stand_in_keep_fault`); err != nil {
			t.Fatal(err)
		}
	}
}

// removedBeforeItsID sets up the case the keep branch answers: a send the reader
// removed here, whose exact id only arrives afterwards, and returns the copy
// Telegram would deliver next.
func removedBeforeItsID(t *testing.T, m *Manager, randomID int64, msgID int, text string) *tg.Message {
	t.Helper()
	const key = "user:8"
	sm := m.standInMessage(key, randomID, text, "", "", 0)
	if err := m.removeStandInHere(key, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	if err := m.onMessageID(context.Background(), tg.Entities{}, &tg.UpdateMessageID{RandomID: randomID, ID: msgID}); err != nil {
		t.Fatal(err)
	}
	return &tg.Message{PeerID: &tg.PeerUser{UserID: 8}, ID: msgID, Date: int(time.Now().Unix()), Out: true, Message: text}
}

// A keep that cannot be written leaves nothing on the screen and nothing spent:
// the row never lands, and the removal is still there for the copy that comes
// again. This is the case a green suite missed, because it only ever ran the
// write that succeeds.
func TestAFailedKeepLeavesNoRowAndKeepsTheRemoval(t *testing.T) {
	m, st, path := keepManagerAt(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	copyMsg := removedBeforeItsID(t, m, 5151, 910, "said then unsaid")
	lift := refuseTheCopy(t, path, 910)

	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, copyMsg); err == nil {
		t.Fatal("a keep the store refused was reported as delivered")
	}
	if _, err := st.GetMessage(key, 910); err == nil {
		t.Fatal("a failed keep left an ordinary visible row behind")
	}
	pending, err := st.HasStandInRemoval(key, 910)
	if err != nil {
		t.Fatal(err)
	}
	if !pending {
		t.Fatal("the removal was spent by a write that never committed")
	}
	lift()
}

// The copy that comes after a failed keep is kept, not stored as an ordinary
// message: the removal survived the failure, so the branch is reached again.
func TestARetryAfterAFailedKeepEndsWithTheKeptRow(t *testing.T) {
	m, st, path := keepManagerAt(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	copyMsg := removedBeforeItsID(t, m, 5252, 911, "said then unsaid")
	lift := refuseTheCopy(t, path, 911)
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, copyMsg); err == nil {
		t.Fatal("a keep the store refused was reported as delivered")
	}
	lift()
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, copyMsg); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(key, 911)
	if err != nil {
		t.Fatalf("the retry did not keep the message: %v", err)
	}
	if !got.Deleted || got.DeletedAt == 0 {
		t.Fatalf("the retried copy is not marked deleted: %+v", got)
	}
	if got.Text != "said then unsaid" {
		t.Fatalf("text = %q", got.Text)
	}
}

// The removal is spent after the keep commits, not before it: once the row is
// kept, nothing is left for the next copy to match, and the kept row stays
// marked when that copy arrives anyway.
func TestTheRemovalIsSpentOnlyAfterTheKeepCommits(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	copyMsg := removedBeforeItsID(t, m, 5353, 912, "said then unsaid")
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, copyMsg); err != nil {
		t.Fatal(err)
	}
	pending, err := st.HasStandInRemoval(key, 912)
	if err != nil {
		t.Fatal(err)
	}
	if pending {
		t.Fatal("the removal is still there after the keep committed")
	}
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, copyMsg); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage(key, 912)
	if err != nil || !got.Deleted {
		t.Fatalf("the second copy un-kept the row: %+v, %v", got, err)
	}
}

// An expiring message is never kept, by this door as by the delete path: the
// row is removed rather than marked, and nothing is drawn.
func TestAnExpiringCopyIsNotKeptByTheStandInPath(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(context.Background(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	copyMsg := removedBeforeItsID(t, m, 5454, 913, "burns")
	copyMsg.TTLPeriod = 60
	events, cancel := m.hub.Subscribe()
	defer cancel()
	if err := m.onAnyNewMessage(context.Background(), tg.Entities{}, copyMsg); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetMessage(key, 913); err == nil {
		t.Fatal("an expiring copy was kept")
	}
	select {
	case ev := <-events:
		if ev.Type == "message" {
			t.Fatalf("an expiring copy was drawn: %+v", ev)
		}
	default:
	}
}
