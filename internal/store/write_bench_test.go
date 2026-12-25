package store

import (
	"fmt"
	"testing"
)

// The write paths a message can take through the store, measured apart so a cost
// can be attributed to one of them instead of to "writes" in general. The floor
// at the end is the same row changed by one statement, which is what the ratio
// in write_cost_test.go is measured against.
//
// Run them together with:
//
//	go test ./internal/store/ -run XXX -bench 'Benchmark(InsertNewMessage|UpdateSameMessage|EditAppendVersion|RawUpdateFloor)' -benchtime=200x
func openPerf(b *testing.B) *Store {
	b.Helper()
	st, err := Open(b.TempDir() + "/uno.db")
	if err != nil {
		b.Fatalf("open store: %v", err)
	}
	b.Cleanup(func() { st.Close() })
	return st
}

// A message this cache has never seen: the insert half of the upsert.
func BenchmarkInsertNewMessage(b *testing.B) {
	st := openPerf(b)
	base := Message{PeerKey: "user:1", SenderKey: "user:1", TS: 1700000000, Text: "a line"}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		m := base
		m.MsgID = i + 1
		if _, err := st.UpsertMessageWithRemoval(m); err != nil {
			b.Fatalf("insert: %v", err)
		}
	}
}

// The same message written again with nothing new: the update half, no history.
func BenchmarkUpdateSameMessage(b *testing.B) {
	st := openPerf(b)
	m := Message{PeerKey: "user:1", MsgID: 1, SenderKey: "user:1", TS: 1700000000, Text: "a line"}
	if _, err := st.UpsertMessageWithRemoval(m); err != nil {
		b.Fatalf("seed: %v", err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := st.UpsertMessageWithRemoval(m); err != nil {
			b.Fatalf("update: %v", err)
		}
	}
}

// An edit that keeps the wording it replaced: the update path plus the history
// append.
func BenchmarkEditAppendVersion(b *testing.B) {
	st := openPerf(b)
	base := Message{PeerKey: "user:1", MsgID: 1, SenderKey: "user:1", TS: 1700000000, Text: "v0", EditTS: 1}
	if _, err := st.UpsertMessageWithRemoval(base); err != nil {
		b.Fatalf("seed: %v", err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		m := base
		m.EditTS = int64(2 + i)
		m.Text = fmt.Sprintf("v%d", i+1)
		if _, err := st.UpsertMessageWithRemoval(m); err != nil {
			b.Fatalf("edit: %v", err)
		}
	}
}

// A page of history arriving at once: what a chat refresh or an older page does.
func BenchmarkPageWriteFifty(b *testing.B) {
	st := openPerf(b)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		msgs := make([]Message, 0, 50)
		for j := 0; j < 50; j++ {
			msgs = append(msgs, Message{PeerKey: "user:1", MsgID: i*50 + j + 1, SenderKey: "user:1",
				TS: int64(1700000000 + j), Text: "a line of history"})
		}
		// The core writes a page one message at a time; there is no batch call.
		for _, m := range msgs {
			if _, err := st.UpsertMessageWithRemoval(m); err != nil {
				b.Fatalf("page write: %v", err)
			}
		}
	}
}

// The floor this package is measured against: one statement, the same row, the
// same transaction cost. The ratio of the store's upsert to this is the number
// that says whether the write path is doing more work than a write.
func BenchmarkRawUpdateFloor(b *testing.B) {
	st := openPerf(b)
	m := Message{PeerKey: "user:1", MsgID: 1, SenderKey: "user:1", TS: 1700000000, Text: "a line"}
	if _, err := st.UpsertMessageWithRemoval(m); err != nil {
		b.Fatalf("seed: %v", err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := st.db.Exec(`UPDATE messages SET text = ? WHERE peer_key = ? AND msg_id = ?`, "a line", m.PeerKey, m.MsgID); err != nil {
			b.Fatalf("raw update: %v", err)
		}
	}
}
