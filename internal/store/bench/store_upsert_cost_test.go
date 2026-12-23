package bench_test

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"uno/internal/store"
)

// TestUpsertCost splits UpsertMessage: the row write alone versus the row plus
// its full-text index entry, which is the difference between a message with
// text and one with none.
func TestUpsertCost(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer st.Close()
	if err := st.UpsertPeer(store.Peer{Key: "channel:1", Kind: store.KindChannel, ID: 1}); err != nil {
		t.Fatalf("peer: %v", err)
	}
	run := func(name string, text string, n int) {
		s := time.Now()
		for i := 1; i <= n; i++ {
			m := store.Message{PeerKey: "channel:1", MsgID: i, SenderKey: "channel:1",
				TS: int64(1700000000 + i), Text: text}
			if err := st.UpsertMessage(m); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		el := time.Since(s)
		t.Logf("%-28s %6.0f us per message (%d msgs in %6.1f ms)", name,
			float64(el.Microseconds())/float64(n), n, float64(el.Microseconds())/1000)
	}
	run("text message (row + FTS)", "the queue skips files it has already converted", 500)
	// Same table, same transaction shape, no full-text row.
	run("no text (row only)", "", 500)
	// A message with text but written twice: the second is an update path.
	run("text, second write (upsert)", "the queue skips files it has already converted", 500)
	_ = fmt.Sprintf
}
