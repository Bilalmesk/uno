package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func putEditFixture(t *testing.T, st *Store, msg Message) {
	t.Helper()
	if err := st.UpsertMessage(msg); err != nil {
		t.Fatal(err)
	}
}

func checkEditSearch(t *testing.T, st *Store, peer, query, want string) {
	t.Helper()
	hits, err := st.SearchPeer(query, peer, 10)
	if err != nil {
		t.Fatal(err)
	}
	if want == "" {
		if len(hits) != 0 {
			t.Fatalf("search %q returned stale terms: %+v", query, hits)
		}
		return
	}
	if len(hits) != 1 || hits[0].Text != want {
		t.Fatalf("search %q must return one current message, got %+v", query, hits)
	}
}

func TestMessageEditCacheRetainsContentAndIndependentState(t *testing.T) {
	st := openTest(t)
	latest := Message{
		PeerKey: "user:5", MsgID: 44, SenderKey: "user:12", TS: 100, ReplyTo: 17,
		Text: "fresh marigold", EditTS: 150, Entities: "new entities", MediaKind: "video", Noforwards: ProtectionAllowed,
		MediaJSON: "new video", InlineButtons: "new buttons", Reactions: "old reactions",
	}
	putEditFixture(t, st, latest)
	// A second peer may have the same numeric ID and needs its own index.
	putEditFixture(t, st, Message{PeerKey: "channel:5", MsgID: 44, Text: "other bluebell"})
	if err := st.SupersedeMessage(latest.PeerKey, latest.MsgID, "previous wording", 151); err != nil {
		t.Fatal(err)
	}
	if kept, err := st.MarkDeleted(latest.PeerKey, latest.MsgID, 160); err != nil || !kept {
		t.Fatalf("keeping recalled message: %v %v", kept, err)
	}
	for _, revision := range []int64{0, 140} {
		stale := Message{
			PeerKey: latest.PeerKey, MsgID: latest.MsgID, SenderKey: "user:35", TS: 90, ReplyTo: 7, Out: true,
			Text: "stale thistle", EditTS: revision, Entities: "old entities", MediaKind: "photo",
			MediaJSON: "old photo", InlineButtons: "old buttons", Reactions: "current reactions",
		}
		putEditFixture(t, st, stale)
		got, err := st.GetMessage(latest.PeerKey, latest.MsgID)
		want := latest
		want.Reactions, want.Deleted, want.DeletedAt = stale.Reactions, true, 160
		// This copy says the message was deleted, and a message the other side
		// took back keeps no older wording: the version recorded while it was
		// live goes with it, and prev_text goes too because it is the same text
		// in a different column.
		want.PrevText, want.PrevTS = "", 0
		want.EditHistory = ""
		if err != nil || got != want {
			t.Fatalf("revision %d changed cached content or state:\ngot  %+v\nwant %+v\nerr %v", revision, got, want, err)
		}
		checkEditSearch(t, st, latest.PeerKey, "marigold", latest.Text)
		checkEditSearch(t, st, latest.PeerKey, "thistle", "")
		checkEditSearch(t, st, "channel:5", "bluebell", "other bluebell")
	}
}

func TestMessageEditCacheAllowsLatestAndEqualSecondUpdates(t *testing.T) {
	st := openTest(t)
	msg := Message{PeerKey: "chat:5", MsgID: 4, Text: "first lupine", EditTS: 120, TTL: 30}
	putEditFixture(t, st, msg)
	// Telegram only supplies seconds. Do not reject an update with the same
	// timestamp or invent a tie-breaker from content/arrival source.
	msg.Text, msg.TTL = "equal foxglove", 0
	putEditFixture(t, st, msg)
	checkEditSearch(t, st, msg.PeerKey, "lupine", "")
	checkEditSearch(t, st, msg.PeerKey, "foxglove", msg.Text)
	msg.Text, msg.EditTS = " ", 140
	putEditFixture(t, st, msg)
	stale := msg
	stale.Text, stale.EditTS = "late bluebell", 135
	putEditFixture(t, st, stale)
	got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
	if err != nil || got.Text != msg.Text || got.EditTS != 140 || got.TTL != 30 {
		t.Fatalf("empty caption, edit timestamp or timer changed: %+v, %v", got, err)
	}
	checkEditSearch(t, st, msg.PeerKey, "foxglove", "")
	checkEditSearch(t, st, msg.PeerKey, "bluebell", "")
}

func TestMessageEditCacheRollsBackIfSearchCannotUpdate(t *testing.T) {
	st := openTest(t)
	msg := Message{PeerKey: "user:7", MsgID: 6, Text: "before cassia", EditTS: 101}
	putEditFixture(t, st, msg)
	if _, err := st.db.Exec("DROP TABLE messages_fts"); err != nil {
		t.Fatal(err)
	}
	newer := msg
	newer.Text, newer.EditTS = "after saffron", 102
	if err := st.UpsertMessage(newer); err == nil {
		t.Fatal("upsert succeeded without updating the full-text index")
	}
	got, err := st.GetMessage(msg.PeerKey, msg.MsgID)
	if got != msg || err != nil {
		t.Fatalf("unindexed text escaped a failed write: %+v %v", got, err)
	}
}

func TestMessageEditCacheConcurrentRevisionsAndIndexAgree(t *testing.T) {
	st := openTest(t)
	const count = 16
	errs := make(chan error, count)
	var writers sync.WaitGroup
	for rev := range count {
		writers.Add(1)
		go func() {
			defer writers.Done()
			errs <- st.UpsertMessage(Message{
				PeerKey: "user:2", MsgID: 9, EditTS: int64(rev + 1),
				Text: fmt.Sprintf("revision token%03d", rev+1),
			})
		}()
	}
	writers.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("writer failed: %v", err)
		}
	}
	want := fmt.Sprintf("revision token%03d", count)
	got, err := st.GetMessage("user:2", 9)
	if got.Text != want || got.EditTS != count || err != nil {
		t.Fatalf("latest revision lost: %+v %v", got, err)
	}
	checkEditSearch(t, st, "user:2", "revision", want)
	for rev := 1; rev < count; rev++ {
		t.Run(fmt.Sprint(rev), func(t *testing.T) {
			checkEditSearch(t, st, "user:2", fmt.Sprintf("token%03d", rev), "")
		})
	}
}

// Every version a message has had is kept, oldest first, and a newer edit
// appends rather than replaces. This is the whole point of the list: the one
// step the app used to keep was lost the second time a message was edited.
func TestEditHistoryKeepsEveryVersion(t *testing.T) {
	st := openTest(t)
	putEditFixture(t, st, Message{PeerKey: "user:7", MsgID: 70, SenderKey: "user:7", TS: 100, Text: "first wording", Noforwards: ProtectionAllowed})
	for _, step := range []struct {
		prev string
		at   int64
		now  string
	}{
		{"first wording", 110, "second wording"},
		{"second wording", 120, "third wording"},
	} {
		if err := st.SupersedeMessage("user:7", 70, step.prev, step.at); err != nil {
			t.Fatal(err)
		}
		putEditFixture(t, st, Message{PeerKey: "user:7", MsgID: 70, SenderKey: "user:7", TS: 100, Text: step.now, EditTS: step.at, Noforwards: ProtectionAllowed})
	}
	got, err := st.GetMessage("user:7", 70)
	if err != nil {
		t.Fatal(err)
	}
	versions := got.Versions()
	if len(versions) != 3 {
		t.Fatalf("versions %+v, want three", versions)
	}
	for i, want := range []struct {
		text string
		ts   int64
	}{{"first wording", 110}, {"second wording", 120}, {"third wording", 120}} {
		if versions[i].Text != want.text || versions[i].TS != want.ts {
			t.Fatalf("version %d is %+v, want %+v", i, versions[i], want)
		}
	}
	// A row from before this column existed has one previous version and no
	// list; it reads as a list of two rather than as no history at all.
	old := Message{PeerKey: "user:7", MsgID: 71, Text: "now", PrevText: "before", PrevTS: 90}
	if got := old.Versions(); len(got) != 2 || got[0].Text != "before" || got[1].Text != "now" {
		t.Fatalf("a pre-column row reads as %+v", got)
	}
}

// A hundred edits do not become a hundred stored copies: the newest versions
// are the ones worth keeping.
func TestEditHistoryIsBounded(t *testing.T) {
	st := openTest(t)
	putEditFixture(t, st, Message{PeerKey: "user:8", MsgID: 80, SenderKey: "user:8", TS: 100, Text: "v0", Noforwards: ProtectionAllowed})
	for i := 1; i <= MaxEditHistory+5; i++ {
		if err := st.SupersedeMessage("user:8", 80, "v"+itoa(i), int64(100+i)); err != nil {
			t.Fatal(err)
		}
	}
	got, err := st.GetMessage("user:8", 80)
	if err != nil {
		t.Fatal(err)
	}
	versions := decodeEditHistory(got.EditHistory)
	if len(versions) != MaxEditHistory {
		t.Fatalf("kept %d versions, want %d", len(versions), MaxEditHistory)
	}
	if versions[len(versions)-1].Text != "v"+itoa(MaxEditHistory+5) {
		t.Fatalf("the newest version is %q", versions[len(versions)-1].Text)
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var digits []byte
	for n > 0 {
		digits = append([]byte{byte('0' + n%10)}, digits...)
		n /= 10
	}
	return string(digits)
}

// openTestWithBusyTimeout opens the same schema over a database that gives up
// on a lock almost at once, so a test can produce the contention the real
// store waits out instead of waiting five seconds for it.
func openTestWithBusyTimeout(t *testing.T, path string, ms int) *Store {
	t.Helper()
	// Open builds the schema and runs the column migrations; the pool is then
	// reopened over the same file with the timeout the test wants.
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

// TestSupersedeWaitsForAnotherWriter is the contention the feature exists for:
// another connection holds the write, so the first attempt fails busy, and the
// version must still be there afterwards.
//
// It pins the retry, not the lock. With a plain BEGIN instead of BEGIN
// IMMEDIATE this test still passes, because the second attempt re-reads and
// lands once the holder has gone - which is exactly why the comment above used
// to be wrong. What it catches is a retry that gives up too early, or a caller
// that discards the error: the version would simply be missing. The snapshot
// window itself is the next test's job, where it is opened by hand.
func TestSupersedeWaitsForAnotherWriter(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	st := openTestWithBusyTimeout(t, path, 1)
	putEditFixture(t, st, Message{PeerKey: "user:7", MsgID: 90, SenderKey: "user:7", TS: 10, Text: "second wording", Noforwards: ProtectionAllowed})
	if err := st.SupersedeMessage("user:7", 90, "first wording", 11); err != nil {
		t.Fatalf("seed: %v", err)
	}
	release := holdWrite(t, path)
	done := make(chan error, 1)
	go func() { done <- st.SupersedeMessage("user:7", 90, "second wording", 12) }()
	time.Sleep(60 * time.Millisecond)
	release()
	if err := <-done; err != nil {
		t.Fatalf("a version was given up on while another writer held the lock: %v", err)
	}
	msg, err := st.GetMessage("user:7", 90)
	if err != nil {
		t.Fatal(err)
	}
	got := msg.Versions()
	if len(got) != 2 || got[0].Text != "first wording" || got[1].Text != "second wording" {
		t.Fatalf("want both versions kept, got %+v", got)
	}
}

// TestEditHistorySurvivesConcurrentEdits is the same property from the other
// side: many writers at once, through two pools, and nothing lost.
func TestEditHistorySurvivesConcurrentEdits(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	first, second := openTestWithBusyTimeout(t, path, 5000), openTestWithBusyTimeout(t, path, 5000)
	putEditFixture(t, first, Message{PeerKey: "user:8", MsgID: 91, SenderKey: "user:8", TS: 10, Text: "final", Noforwards: ProtectionAllowed})
	const writers = 12
	var wg sync.WaitGroup
	errs := make(chan error, writers)
	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			st := first
			if n%2 == 1 {
				st = second
			}
			if err := st.SupersedeMessage("user:8", 91, fmt.Sprintf("version %02d", n), int64(100+n)); err != nil {
				errs <- err
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Errorf("a concurrent edit was refused: %v", err)
	}
	msg, err := first.GetMessage("user:8", 91)
	if err != nil {
		t.Fatal(err)
	}
	// Versions() ends with what the message says now, which is the row's own
	// text and not one of the versions written here.
	got := msg.Versions()
	if len(got) != writers+1 || got[len(got)-1].Text != "final" {
		t.Fatalf("want %d versions and the current text, got %d: %+v", writers, len(got), got)
	}
	seen := map[string]bool{}
	for _, v := range got {
		seen[v.Text] = true
	}
	for i := 0; i < writers; i++ {
		if want := fmt.Sprintf("version %02d", i); !seen[want] {
			t.Errorf("%q was lost: %+v", want, got)
		}
	}
}

// TestSupersedeSurvivesAWriteLandingBetweenTheReadAndTheWrite is the lost
// version, reproduced rather than hoped for.
//
// A deferred transaction reads the list and only then asks to write. If another
// connection commits in that window, SQLite answers SQLITE_BUSY_SNAPSHOT and
// busy_timeout does not wait, because a stale snapshot cannot be repaired by
// waiting. Taking the write lock before the read closes the window instead of
// papering over it, and this test opens the window by hand.
func TestSupersedeSurvivesAWriteLandingBetweenTheReadAndTheWrite(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	st := openTestWithBusyTimeout(t, path, 50)
	other := openTestWithBusyTimeout(t, path, 50)
	putEditFixture(t, st, Message{PeerKey: "user:9", MsgID: 92, SenderKey: "user:9", TS: 10, Text: "third wording", Noforwards: ProtectionAllowed})
	if _, err := st.db.Exec(`CREATE TABLE IF NOT EXISTS write_probe (x INTEGER)`); err != nil {
		t.Fatal(err)
	}
	if err := st.SupersedeMessage("user:9", 92, "first wording", 11); err != nil {
		t.Fatalf("seed: %v", err)
	}
	// The competing commit. It is ignored on purpose: while this transaction
	// holds the write lock the other connection cannot get in, which is the
	// point, and its refusal is the evidence that it could not.
	var refused bool
	st.editAfterRead = func() {
		_, err := other.db.Exec(`INSERT INTO write_probe (x) VALUES (1)`)
		refused = err != nil
	}
	err := st.SupersedeMessage("user:9", 92, "second wording", 12)
	st.editAfterRead = nil
	if err != nil {
		t.Fatalf("the version was refused when a write landed mid-transaction: %v", err)
	}
	if !refused {
		t.Fatalf("another connection committed inside the transaction: the read and the write are not under one lock")
	}
	msg, err := st.GetMessage("user:9", 92)
	if err != nil {
		t.Fatal(err)
	}
	got := msg.Versions()
	if len(got) != 3 || got[0].Text != "first wording" || got[1].Text != "second wording" || got[2].Text != "third wording" {
		t.Fatalf("want every version in order, got %+v", got)
	}
}

// The negatives below are the ones dot33 asked for: not "the page hides it" but
// "the row does not carry it and the answer the API sends does not carry it".
// Each one is paired with a positive control in the same test, so a run where
// nothing is ever kept cannot read as a pass.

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

func historyOf(t *testing.T, st *Store, peer string, id int) Message {
	t.Helper()
	m, err := st.GetMessage(peer, id)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestHistoryIsNotKeptForAMessageThatMayNotHaveOne(t *testing.T) {
	hidden := true
	cases := []struct {
		name  string
		build func() Message
	}{
		{"protected", func() Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: "now", Noforwards: ProtectionProtected}
		}},
		{"timed", func() Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: "now", TTL: 30, Noforwards: ProtectionAllowed}
		}},
		// A deleted message follows the same rule, and is covered where it can be
		// reached: a row becomes deleted through the delete path rather than an
		// insert, so the case lives in
		// TestMessageEditCacheRetainsContentAndIndependentState.
		{"a hidden edit", func() Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: "now", EditHide: &hidden, Noforwards: ProtectionAllowed}
		}},
		{"protection unknown", func() Message {
			return Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: "now"}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			st := openTest(t)
			putEditFixture(t, st, c.build())
			if err := st.SupersedeMessage("user:21", 110, "before", 11); err != nil {
				t.Fatal(err)
			}
			m := historyOf(t, st, "user:21", 110)
			if m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0 {
				t.Fatalf("%s: the row kept a version it may not: %+v", c.name, m)
			}
			if payload := apiPayload(t, m); strings.Contains(payload, "edit_history") || strings.Contains(payload, "prev_text") {
				t.Fatalf("%s: the API answer carries the version: %s", c.name, payload)
			}
			// Positive control: the same fixture, allowed, does keep one.
			control := openTest(t)
			putEditFixture(t, control, Message{PeerKey: "user:21", MsgID: 110, SenderKey: "user:21", TS: 10, Text: "now", Noforwards: ProtectionAllowed})
			if err := control.SupersedeMessage("user:21", 110, "before", 11); err != nil {
				t.Fatal(err)
			}
			if got := historyOf(t, control, "user:21", 110); len(got.Versions()) != 2 {
				t.Fatalf("%s: the control kept %d versions, so this test proves nothing", c.name, len(got.Versions()))
			}
		})
	}
}

// TestBecomingProtectedDropsTheHistoryAlreadyKept is the sharp case: text kept
// while the message was public, then noforwards set afterwards.
func TestBecomingProtectedDropsTheHistoryAlreadyKept(t *testing.T) {
	st := openTest(t)
	putEditFixture(t, st, Message{PeerKey: "user:22", MsgID: 120, SenderKey: "user:22", TS: 10, Text: "second", Noforwards: ProtectionAllowed})
	if err := st.SupersedeMessage("user:22", 120, "first", 11); err != nil {
		t.Fatal(err)
	}
	if got := historyOf(t, st, "user:22", 120); got.EditHistory == "" {
		t.Fatal("the fixture never recorded a version, so this test proves nothing")
	}
	if err := st.UpsertMessage(Message{PeerKey: "user:22", MsgID: 120, SenderKey: "user:22", TS: 10, Text: "second", Noforwards: ProtectionProtected}); err != nil {
		t.Fatal(err)
	}
	m := historyOf(t, st, "user:22", 120)
	if m.EditHistory != "" || m.PrevText != "" || m.PrevTS != 0 {
		t.Fatalf("the row kept the versions a protection answer forbids: %+v", m)
	}
	// Protection lifted again does not bring the list back: it was dropped, and
	// nothing else holds a copy.
	if err := st.UpsertMessage(Message{PeerKey: "user:22", MsgID: 120, SenderKey: "user:22", TS: 10, Text: "second", Noforwards: ProtectionAllowed}); err != nil {
		t.Fatal(err)
	}
	if m := historyOf(t, st, "user:22", 120); m.EditHistory != "" {
		t.Fatalf("the dropped list came back: %+v", m)
	}
}

// TestPurgeEditHistoryEmptiesTheLists is what turning the setting off runs.
func TestPurgeEditHistoryEmptiesTheLists(t *testing.T) {
	st := openTest(t)
	putEditFixture(t, st, Message{PeerKey: "user:23", MsgID: 130, SenderKey: "user:23", TS: 10, Text: "second", Noforwards: ProtectionAllowed})
	if err := st.SupersedeMessage("user:23", 130, "first", 11); err != nil {
		t.Fatal(err)
	}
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
