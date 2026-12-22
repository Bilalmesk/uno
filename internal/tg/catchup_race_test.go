package tg

import (
	"context"
	"testing"
	"time"

	"uno/internal/store"
)

// A catch-up whose context is cancelled while it is parked on the shared gate
// must come back, not wait out the pause: it runs at connect, and a connect
// that is abandoned should not leave a goroutine holding the gate.
func TestCatchUpStopsWhileParkedOnTheGate(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for i, peer := range []string{"user:1", "user:2", "user:3"} {
		if err := st.UpsertDialog(store.Dialog{PeerKey: peer, TopMessage: i + 1, OrderTS: int64(10 - i)}); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manager{st: st, hub: NewHub()}
	var asked int
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) {
		asked++
		return nil, nil
	}
	// A long pause is in force, so the first wait is where it will be cancelled.
	m.gate.Note(time.Minute, "test pause")

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	err = m.catchUp(ctx)
	if held := time.Since(start); held > 5*time.Second {
		t.Fatalf("a cancelled catch-up held for %v", held)
	}
	if asked != 0 {
		t.Fatalf("a cancelled catch-up still asked for %d chat(s)", asked)
	}
	if err == nil {
		t.Fatal("a catch-up that never ran its chats reported success")
	}
}

// Two catch-ups at once is the shape the race detector cares about: both wait on
// the one gate while either can note a throttle on it.
func TestTwoCatchUpsCanRunAtOnce(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for i, peer := range []string{"user:1", "user:2"} {
		if err := st.UpsertDialog(store.Dialog{PeerKey: peer, TopMessage: i + 1, OrderTS: int64(10 - i)}); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manager{st: st, hub: NewHub()}
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) {
		return nil, nil
	}
	done := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { done <- m.catchUp(context.Background()) }()
	}
	for i := 0; i < 2; i++ {
		if err := <-done; err != nil {
			t.Fatalf("catch-up %d: %v", i, err)
		}
	}
}
