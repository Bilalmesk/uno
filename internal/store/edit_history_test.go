package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// The version list is written by the same statement that replaces the text, so
// these tests drive it the way the app does: an edit is an upsert that carries a
// newer edit_ts, and nothing else records a version.

func putEditFixture(t *testing.T, st *Store, msg Message) {
	t.Helper()
	if err := st.UpsertMessage(msg); err != nil {
		t.Fatal(err)
	}
}

func keepEditsOn(t *testing.T, st *Store) {
	t.Helper()
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
}

func editTo(t *testing.T, st *Store, peer string, id int, text string, editTS int64) {
	t.Helper()
	if err := st.UpsertMessage(Message{PeerKey: peer, MsgID: id, SenderKey: peer, TS: 100, Text: text, EditTS: editTS, Noforwards: ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
}

func historyOf(t *testing.T, st *Store, peer string, id int) Message {
	t.Helper()
	m, err := st.GetMessage(peer, id)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// apiPayload is what GET /api/messages puts on the wire for one message: the
// handler sends the store slice, so the row's own JSON is the answer.
func apiPayload(t *testing.T, m Message) string {
	t.Helper()
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// openTestWithBusyTimeout opens the same schema over a database that gives up on
// a lock almost at once, so a test can produce contention the real store waits
// out instead of waiting five seconds for it.
func openTestWithBusyTimeout(t *testing.T, path string, ms int) *Store {
	t.Helper()
	migrated, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	_ = migrated.Close()
	db, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(%d)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)", path, ms))
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	db.SetMaxOpenConns(4)
	st := &Store{db: db}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

// holdWrite takes the write lock from a connection outside the store's pool and
// holds it until the returned func is called.
func holdWrite(t *testing.T, path string) func() {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(0)&_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatalf("open holder: %v", err)
	}
	conn, err := db.Conn(context.Background())
	if err != nil {
		t.Fatalf("holder conn: %v", err)
	}
	if _, err := conn.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatalf("holder begin: %v", err)
	}
	return func() {
		if _, err := conn.ExecContext(context.Background(), "COMMIT"); err != nil {
			t.Errorf("holder commit: %v", err)
		}
		_ = conn.Close()
		_ = db.Close()
	}
}

func TestEveryAcceptedEditKeepsTheWordingItReplaced(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:7", MsgID: 70, SenderKey: "user:7", TS: 100, Text: "first wording", Noforwards: ProtectionAllowed})
	editTo(t, st, "user:7", 70, "second wording", 110)
	editTo(t, st, "user:7", 70, "third wording", 120)
	m := historyOf(t, st, "user:7", 70)
	got := m.Versions()
	if len(got) != 3 || got[0].Text != "first wording" || got[1].Text != "second wording" || got[2].Text != "third wording" {
		t.Fatalf("want every version in order, got %+v", got)
	}
	if got[0].TS != 0 || got[1].TS != 110 {
		t.Fatalf("each version carries the edit time that replaced it: %+v", got)
	}
}

// TestARejectedStaleEditRecordsNothing is the watch's negative control: a stale
// revision loses the edit_ts comparison, so it must not append the wording it
// would have replaced. Three edits, three versions - not four.
func TestARejectedStaleEditRecordsNothing(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:7", MsgID: 71, SenderKey: "user:7", TS: 100, Text: "first wording", Noforwards: ProtectionAllowed})
	editTo(t, st, "user:7", 71, "second wording", 110)
	editTo(t, st, "user:7", 71, "third wording", 120)
	// A stale copy of the message: an older edit_ts than the row carries.
	editTo(t, st, "user:7", 71, "a stale wording", 105)
	m := historyOf(t, st, "user:7", 71)
	if m.Text != "third wording" {
		t.Fatalf("a stale revision changed the text: %+v", m)
	}
	if got := m.Versions(); len(got) != 3 {
		t.Fatalf("a rejected revision recorded a version: %+v", got)
	}
	if strings.Contains(m.EditHistory, "a stale wording") {
		t.Fatalf("the rejected wording is in the list: %s", m.EditHistory)
	}
}

func TestTheListIsBounded(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:8", MsgID: 80, SenderKey: "user:8", TS: 100, Text: "v00", Noforwards: ProtectionAllowed})
	for i := 1; i <= 25; i++ {
		editTo(t, st, "user:8", 80, fmt.Sprintf("v%02d", i), int64(100+i))
	}
	m := historyOf(t, st, "user:8", 80)
	stored := decodeEditHistory(m.EditHistory)
	if len(stored) != MaxEditHistory {
		t.Fatalf("kept %d versions, want %d", len(stored), MaxEditHistory)
	}
	if stored[len(stored)-1].Text != "v24" {
		t.Fatalf("the newest version is not the last: %+v", stored)
	}
}

func TestHistoryIsNotKeptForAMessageThatMayNotHaveOne(t *testing.T) {
	hidden := true
	// Each case builds a message in its own state, and the edit that follows
	// carries the same state, because the row's state at the moment of the edit
	// is the one the incoming copy reports.
	cases := []struct {
		name string
		mk   func(text string, editTS int64) Message
	}{
		{"protected", func(text string, editTS int64) Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: text, EditTS: editTS, Noforwards: ProtectionProtected}
		}},
		{"timed", func(text string, editTS int64) Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: text, EditTS: editTS, TTL: 30, Noforwards: ProtectionAllowed}
		}},
		{"auto-delete", func(text string, editTS int64) Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: text, EditTS: editTS, AutoDelete: true, Noforwards: ProtectionAllowed}
		}},
		{"a hidden edit", func(text string, editTS int64) Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: text, EditTS: editTS, EditHide: &hidden, Noforwards: ProtectionAllowed}
		}},
		{"protection unknown", func(text string, editTS int64) Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: text, EditTS: editTS}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			st := openTest(t)
			keepEditsOn(t, st)
			putEditFixture(t, st, c.mk("now", 0))
			if err := st.UpsertMessage(c.mk("later wording", 20)); err != nil {
				t.Fatal(err)
			}
			m := historyOf(t, st, "user:21", 110)
			if m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0 {
				t.Fatalf("%s: the row kept a version it may not: %+v", c.name, m)
			}
			if payload := apiPayload(t, m); strings.Contains(payload, "edit_history") || strings.Contains(payload, "prev_text") {
				t.Fatalf("%s: the API answer carries it: %s", c.name, payload)
			}
			// Positive control: the same edit on an allowed message does keep one.
			control := openTest(t)
			keepEditsOn(t, control)
			putEditFixture(t, control, Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: "now", Noforwards: ProtectionAllowed})
			editTo(t, control, "user:21", 110, "later wording", 20)
			if got := historyOf(t, control, "user:21", 110); len(got.Versions()) != 2 {
				t.Fatalf("%s: the control kept %d versions, so this test proves nothing", c.name, len(got.Versions()))
			}
		})
	}
}

func TestBecomingProtectedDropsTheHistoryAlreadyKept(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:22", MsgID: 120, SenderKey: "user:22", TS: 10, Text: "second", Noforwards: ProtectionAllowed})
	editTo(t, st, "user:22", 120, "third", 20)
	if got := historyOf(t, st, "user:22", 120); got.EditHistory == "" {
		t.Fatal("the fixture never recorded a version, so this test proves nothing")
	}
	if err := st.UpsertMessage(Message{PeerKey: "user:22", MsgID: 120, SenderKey: "user:22", TS: 10, Text: "third", EditTS: 20, Noforwards: ProtectionProtected}); err != nil {
		t.Fatal(err)
	}
	m := historyOf(t, st, "user:22", 120)
	if m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0 {
		t.Fatalf("the row kept the versions a protection answer forbids: %+v", m)
	}
	// Lifting it again does not bring the list back.
	if err := st.UpsertMessage(Message{PeerKey: "user:22", MsgID: 120, SenderKey: "user:22", TS: 10, Text: "third", EditTS: 20, Noforwards: ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
	if m := historyOf(t, st, "user:22", 120); m.EditHistory != "" {
		t.Fatalf("the dropped list came back: %+v", m)
	}
}

func TestMarkDeletedDropsTheVersionsAtRest(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:39", MsgID: 149, SenderKey: "user:39", TS: 100, Text: "first", Noforwards: ProtectionAllowed})
	editTo(t, st, "user:39", 149, "second", 120)
	if m := historyOf(t, st, "user:39", 149); m.EditHistory == "" || m.PrevText == "" {
		t.Fatal("nothing was kept, so this test proves nothing")
	}
	kept, err := st.MarkDeleted("user:39", 149, 200)
	if err != nil || !kept {
		t.Fatalf("the message was not kept: kept=%v err=%v", kept, err)
	}
	m := historyOf(t, st, "user:39", 149)
	if m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0 {
		t.Fatalf("a deleted message kept its earlier wording: %+v", m)
	}
	if payload := apiPayload(t, m); strings.Contains(payload, "edit_history") || strings.Contains(payload, "prev_text") {
		t.Fatalf("the API answer carries it: %s", payload)
	}
}

func TestAnOlderRowWithATimerIsRedactedFromTheAnswer(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:41", MsgID: 151, SenderKey: "user:41", TS: 100, Text: "current", Noforwards: ProtectionAllowed})
	if _, err := st.db.Exec(`UPDATE messages SET edit_history = '[{"text":"older","ts":120}]', prev_text = 'older', prev_ts = 120, auto_delete = 1 WHERE peer_key = 'user:41' AND msg_id = 151`); err != nil {
		t.Fatal(err)
	}
	m := historyOf(t, st, "user:41", 151)
	if !m.AutoDelete {
		t.Fatal("the row does not report its timer, so the redaction cannot see it")
	}
	if st.MayKeepVersion(m) {
		t.Fatal("a timed row is keepable according to the rule")
	}
}

func TestPurgeEditHistoryEmptiesTheLists(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:23", MsgID: 130, SenderKey: "user:23", TS: 10, Text: "first", Noforwards: ProtectionAllowed})
	editTo(t, st, "user:23", 130, "second", 20)
	if got := historyOf(t, st, "user:23", 130); got.EditHistory == "" || got.PrevText == "" {
		t.Fatal("nothing to purge, so this test proves nothing")
	}
	if err := st.PurgeEditHistory(); err != nil {
		t.Fatal(err)
	}
	m := historyOf(t, st, "user:23", 130)
	if m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0 {
		t.Fatalf("the purge left a version behind: %+v", m)
	}
	if m.Text != "second" {
		t.Fatalf("the purge took the message's own text: %+v", m)
	}
}

func TestTheSwitchLandsWhileAnotherWriterHoldsTheLock(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	st := openTestWithBusyTimeout(t, path, 1)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:42", MsgID: 152, SenderKey: "user:42", TS: 100, Text: "first", Noforwards: ProtectionAllowed})
	editTo(t, st, "user:42", 152, "second", 120)
	if m := historyOf(t, st, "user:42", 152); m.EditHistory == "" {
		t.Fatal("nothing was kept, so this test proves nothing")
	}
	release := holdWrite(t, path)
	done := make(chan error, 1)
	go func() { done <- st.PurgeEditHistory() }()
	time.Sleep(60 * time.Millisecond)
	release()
	if err := <-done; err != nil {
		t.Fatalf("the switch was refused while another writer held the lock: %v", err)
	}
	if m := historyOf(t, st, "user:42", 152); m.EditHistory != "" {
		t.Fatalf("the purge reported success and left a version: %+v", m)
	}
}

// TestTwoEditsInsideOneSecondBothRecord is the mirror fault: the append was
// gated on a strictly newer edit_ts while the text was replaced on an equal one,
// so two edits inside the same second replaced the wording and recorded nothing.
// Telegram's edit date has one-second resolution, so this is what typing fast
// produces, not a corner.
func TestTwoEditsInsideOneSecondBothRecord(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	putEditFixture(t, st, Message{PeerKey: "user:9", MsgID: 90, SenderKey: "user:9", TS: 100, Text: "first wording", Noforwards: ProtectionAllowed})
	// Both edits carry the same second.
	editTo(t, st, "user:9", 90, "second wording", 110)
	editTo(t, st, "user:9", 90, "third wording", 110)
	// A duplicate of the same revision changes nothing and records nothing.
	editTo(t, st, "user:9", 90, "third wording", 110)
	// A later edit is recorded as usual.
	editTo(t, st, "user:9", 90, "fourth wording", 120)
	m := historyOf(t, st, "user:9", 90)
	got := m.Versions()
	if len(got) != 4 {
		t.Fatalf("want four versions, got %d: %+v", len(got), got)
	}
	want := []string{"first wording", "second wording", "third wording", "fourth wording"}
	for i, text := range want {
		if got[i].Text != text {
			t.Fatalf("version %d is %q, want %q: %+v", i, got[i].Text, text, got)
		}
	}
	if m.Text != "fourth wording" {
		t.Fatalf("the row says %q", m.Text)
	}
}
