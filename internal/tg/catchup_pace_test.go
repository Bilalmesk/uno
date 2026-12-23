package tg

import (
	"context"
	"testing"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Catch-up re-fetches the newest page of the twenty most recent chats on every
// connect. Fired back to back it is the cheapest way to earn the session's
// first flood wait, and that wait lands on the gate every other request shares,
// so it goes through the gate and paces itself the way the chat-list pages and
// the Vault scan do.
func TestCatchUpWaitsOnTheFloodGateAndPacesItself(t *testing.T) {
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

	var calls []time.Time
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) {
		calls = append(calls, time.Now())
		return nil, nil
	}

	// A pause already in force must be respected before the first request.
	m.gate.Note(300*time.Millisecond, "test pause")
	start := time.Now()
	if err := m.catchUp(context.Background()); err != nil {
		t.Fatalf("catch-up: %v", err)
	}
	if len(calls) != 3 {
		t.Fatalf("catch-up asked for %d chats, want 3", len(calls))
	}
	if held := calls[0].Sub(start); held < 250*time.Millisecond {
		t.Fatalf("first request went out after %v with a 300ms pause in force", held)
	}
	if gap := calls[2].Sub(calls[1]); gap < 100*time.Millisecond {
		t.Fatalf("two chats went out %v apart, want the pace between them", gap)
	}
}

// A throttle inside catch-up is a pause on the shared gate, not a lost chat:
// the same chat is asked for again once the pause is over.
func TestCatchUpRetriesAThrottledChat(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertDialog(store.Dialog{PeerKey: "user:1", TopMessage: 1, OrderTS: 10}); err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: st, hub: NewHub()}
	throttled := false
	m.catchUpHistory = func(context.Context, string, int, int) ([]store.Message, error) {
		if !throttled {
			throttled = true
			return nil, &tgerr.Error{Code: 420, Type: "FLOOD_WAIT", Argument: 0}
		}
		return nil, nil
	}
	if err := m.catchUp(context.Background()); err != nil {
		t.Fatalf("a throttled chat was reported as a failed catch-up: %v", err)
	}
	if !throttled {
		t.Fatal("the fake never throttled")
	}
	if _, reason := m.gate.Until(); reason != "catch-up flood wait" {
		t.Fatalf("the throttle was not recorded on the shared gate: %q", reason)
	}
}
