package store

import (
	"testing"
	"time"
)

// TestKeepSettingIsReadOnceForManyWrites is the number the hot path is held to.
//
// Every message written asks whether the edit switch is on. Reading it from the
// database on every write was one extra statement per message - about a fifth of
// the cost of an upsert - for a value that changes when a person flips a switch.
// The count below fails if that read comes back, which is how this was found.
func TestKeepSettingIsReadOnceForManyWrites(t *testing.T) {
	st := openTest(t)
	keepEditsOn(t, st)
	m := Message{PeerKey: "user:9", MsgID: 1, SenderKey: "user:9", TS: 100, Text: "a line", Noforwards: ProtectionAllowed}
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	// The first write that replaces a row reads it; every write after that must
	// not. An insert asks nothing, because there is no wording to keep.
	m.EditTS = 1
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	reads := st.KeepSettingReads()
	for i := 0; i < 200; i++ {
		m.EditTS = int64(i + 1)
		m.Text = "a line"
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	if got := st.KeepSettingReads() - reads; got != 0 {
		t.Fatalf("the write path asked the database for the setting %d times after the first read", got)
	}
	// A switch flipped on the settings screen is in force for the very next
	// message written. The cache is only worth having if it cannot answer with
	// what the setting used to be: a settings change that waits for a restart is
	// a bug that looks like the setting is broken.
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":false}`); err != nil {
		t.Fatal(err)
	}
	m.EditTS = 500
	m.Text = "the wording after the switch went off"
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	if kept := historyOf(t, st, m.PeerKey, m.MsgID); kept.EditHistory != "" || kept.PrevText != "" {
		t.Fatalf("a write after the switch went off still kept a version: %+v", kept)
	}
	// And back on again, in the other direction.
	if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
		t.Fatal(err)
	}
	m.EditTS = 501
	m.Text = "the wording after the switch came back on"
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	if kept := historyOf(t, st, m.PeerKey, m.MsgID); kept.EditHistory == "" {
		t.Fatalf("a write after the switch came back on kept nothing: %+v", kept)
	}
}

// TestUpsertCostStaysWithinItsBudget holds the write path to a ratio rather than
// to a clock: the store's upsert against one raw statement on the same row, in
// the same process, so the machine's speed cancels out.
//
// Measured on this code: about 13.5x. The head of the branch that added the edit
// history measured about 19x, because the decision was three CASE expressions
// and a registered SQLite function evaluated for every write. The bound sits
// between them, so the shape that cost a third of a write fails here.
func TestUpsertCostStaysWithinItsBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("a timing test")
	}
	st := openTest(t)
	keepEditsOn(t, st)
	m := Message{PeerKey: "user:8", MsgID: 1, SenderKey: "user:8", TS: 100, Text: "a line", Noforwards: ProtectionAllowed}
	if err := st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	floor := medianPerOp(5, func() {
		if _, err := st.db.Exec(`UPDATE messages SET text = ? WHERE peer_key = ? AND msg_id = ?`, "a line", m.PeerKey, m.MsgID); err != nil {
			t.Fatal(err)
		}
	})
	cost := medianPerOp(5, func() {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	})
	ratio := float64(cost) / float64(floor)
	if ratio > 16 {
		t.Fatalf("an upsert costs %.1fx one statement on the same row (%s against %s); the decision work belongs outside the statement", ratio, cost, floor)
	}
}

// medianPerOp times one round of the work, five times, and returns the middle
// answer: one slow round on a shared runner should not fail the build.
func medianPerOp(rounds int, work func()) time.Duration {
	const perRound = 100
	results := make([]time.Duration, 0, rounds)
	for r := 0; r < rounds; r++ {
		start := time.Now()
		for i := 0; i < perRound; i++ {
			work()
		}
		results = append(results, time.Since(start)/perRound)
	}
	for i := 1; i < len(results); i++ {
		for j := i; j > 0 && results[j] < results[j-1]; j-- {
			results[j], results[j-1] = results[j-1], results[j]
		}
	}
	return results[len(results)/2]
}
