//go:build measure

package store

import (
	"runtime"
	"testing"
	"time"
)

// TestMeasureUpsertCost records what a write costs against one raw statement on
// the same row, and prints it in one line so a run leaves the number behind.
//
// It is a measurement, not a gate. The same code has read 13.5x, 17.2x, 17.7x
// and 18.7x on four machines, while the shape it was meant to catch read 19x, so
// a unit test bound on this number decides which machine is running rather than
// whether the code is good. The statement count in
// upsert_statements_test.go is the guard; this is the record, and the workflow
// that runs it fails only on a number wide enough to mean a doubling.
//
//	go test -tags measure ./internal/store -run TestMeasureUpsertCost -v
func TestMeasureUpsertCost(t *testing.T) {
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
	// One line, fixed field order, so a later run can be compared by reading it.
	t.Logf("UPSERT_COST ratio=%.1f cost=%s floor=%s go=%s %s/%s",
		ratio, cost.Round(time.Microsecond), floor.Round(time.Microsecond),
		runtime.Version(), runtime.GOOS, runtime.GOARCH)
}

// medianPerOp times one round of the work, five times, and returns the middle
// answer: one slow round on a shared runner should not move the number.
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
