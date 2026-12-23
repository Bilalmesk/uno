package bench_test

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"uno/internal/store"
)

// TestStorePageCost measures the store work behind opening a chat and scrolling
// a page of it, with 10k messages cached - the core-side half of a number the
// page benchmark can only see as a stub.
func TestStorePageCost(t *testing.T) {
	dir := t.TempDir()
	openStart := time.Now()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer st.Close()
	openMs := float64(time.Since(openStart).Microseconds()) / 1000
	t.Logf("store.Open (fresh db, schema) %6.1f ms", openMs)

	if err := st.UpsertPeer(store.Peer{Key: "channel:1", Kind: store.KindChannel, ID: 1, Title: "Bench"}); err != nil {
		t.Fatalf("peer: %v", err)
	}
	texts := []string{"did the login flow finally work?", "yes, then straight in", "ok", "the queue skips files"}
	const n = 10000
	writeStart := time.Now()
	for i := 1; i <= n; i++ {
		m := store.Message{PeerKey: "channel:1", MsgID: i, SenderKey: "channel:1",
			TS: int64(1700000000 + i*60), Text: texts[i%len(texts)], Out: i%3 == 0}
		if err := st.UpsertMessage(m); err != nil {
			t.Fatalf("upsert %d: %v", i, err)
		}
	}
	writeEl := time.Since(writeStart)
	t.Logf("%d messages written in %6.1f ms (%5.0f us each)", n, float64(writeEl.Microseconds())/1000,
		float64(writeEl.Microseconds())/float64(n))

	best := func(f func() error) (time.Duration, error) {
		var b time.Duration
		for rep := 0; rep < 5; rep++ {
			s := time.Now()
			if err := f(); err != nil {
				return 0, err
			}
			if el := time.Since(s); b == 0 || el < b {
				b = el
			}
		}
		return b, nil
	}

	// The newest page: what opening a chat asks for.
	var got []store.Message
	if d, err := best(func() error {
		var e error
		got, e = st.Messages("channel:1", 0, 50)
		return e
	}); err != nil {
		t.Fatalf("messages: %v", err)
	} else {
		t.Logf("open a chat (newest 50 of %d)   %6.1f us  (%d rows)", n, float64(d.Microseconds()), len(got))
	}

	// One page back from the middle: what scrolling asks for.
	if d, err := best(func() error {
		_, e := st.Messages("channel:1", 5000, 50)
		return e
	}); err != nil {
		t.Fatalf("messages before: %v", err)
	} else {
		t.Logf("one page back (before=5000)     %6.1f us", float64(d.Microseconds()))
	}

	// A window around a message: what a jump-to-message asks for.
	if d, err := best(func() error {
		_, e := st.MessagesAround("channel:1", 5000, 20)
		return e
	}); err != nil {
		t.Fatalf("around: %v", err)
	} else {
		t.Logf("window around one message       %6.1f us", float64(d.Microseconds()))
	}

	// The cost of caching one incoming page (50 messages), which is what a
	// history fetch pays before the page can draw it. Measured both ways: one
	// write per message, and the page written in one transaction through the
	// refill path the history fetch uses.
	page := func(base int) []store.Message {
		rows := make([]store.Message, 0, 50)
		for i := base; i < base+50; i++ {
			rows = append(rows, store.Message{PeerKey: "channel:1", MsgID: i, SenderKey: "channel:1",
				TS: int64(1700000000 + i*60), Text: fmt.Sprintf("new %d", i)})
		}
		return rows
	}
	pageStart := time.Now()
	for _, m := range page(n + 1) {
		_ = st.UpsertMessage(m)
	}
	t.Logf("cache one incoming page of 50, one write each   %6.1f ms", float64(time.Since(pageStart).Microseconds())/1000)

	batchedStart := time.Now()
	epoch := st.CollectRefillEpoch()
	if _, err := st.ApplyRefillIfCurrent(epoch, func(write func(store.Message) error, flush func() error) error {
		for _, m := range page(n + 101) {
			if err := write(m); err != nil {
				return err
			}
		}
		return flush()
	}); err != nil {
		t.Fatalf("page: %v", err)
	}
	t.Logf("cache one incoming page of 50, one transaction  %6.1f ms", float64(time.Since(batchedStart).Microseconds())/1000)
}
