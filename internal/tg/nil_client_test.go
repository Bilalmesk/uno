package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
)

// Typing and a reaction both look the peer up in the cache first, and the cache
// answers with no connection at all. The next line was m.client.API(), so a
// window that sent either while the core was disconnected took the whole core
// down instead of saying it was not connected. A nil client is the state every
// manager starts in, so this is the cheapest way to hold that.
func TestSendingToADisconnectedManagerDoesNotPanic(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/cache.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertPeer(store.Peer{Key: "user:7", Kind: store.KindUser, ID: 7, Title: "Sam"}); err != nil {
		t.Fatal(err)
	}
	cfg, hub := config.Default(), NewHub()
	m := New(dir, cfg, st, hub) // Never started: the client is nil.

	ctx := context.Background()
	if err := m.SendTyping(ctx, "user:7"); err == nil {
		t.Fatal("typing with no connection reported success")
	} else if !strings.Contains(err.Error(), "not connected") {
		t.Fatalf("typing with no connection said %q", err)
	}

	if err := m.SendReaction(ctx, "user:7", 5, "👍", 0); err == nil {
		t.Fatal("a reaction with no connection reported success")
	} else if !strings.Contains(err.Error(), "not connected") {
		t.Fatalf("a reaction with no connection said %q", err)
	}

	// The rest of the manager must still answer: a panic would have taken the
	// process, not just this call.
	if _, err := m.History(ctx, "user:7", 0, 10); err != nil && errors.Is(err, context.Canceled) {
		t.Fatalf("history after the refused calls: %v", err)
	}
}
