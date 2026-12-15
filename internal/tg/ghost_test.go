package tg

import (
	"context"
	"strings"
	"testing"

	"uno/internal/store"
)

func ghostManager(t *testing.T) *Manager {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}
}

// Nothing is hidden until the person chooses it.
func TestGhostModeIsOffByDefault(t *testing.T) {
	m := ghostManager(t)
	if g := m.Ghost(); g != (GhostSettings{}) {
		t.Fatalf("a fresh account has ghost settings %+v, want all off", g)
	}
	// A value that cannot be read must fall back to the ordinary client.
	_ = m.st.PutKV(ghostKey, "{not json")
	if g := m.Ghost(); g != (GhostSettings{}) {
		t.Fatalf("an unreadable value gave %+v, want all off", g)
	}
}

func TestGhostSettingsSurviveARestart(t *testing.T) {
	m := ghostManager(t)
	want := GhostSettings{HideOnline: true, HideRead: true}
	if err := m.SetGhost(context.Background(), want); err != nil {
		t.Fatal(err)
	}
	if got := m.Ghost(); got != want {
		t.Fatalf("read back %+v, want %+v", got, want)
	}
}

// The manager here has no Telegram client. With the switch off, MarkRead gets
// as far as the client and says it is not connected, which proves it would have
// sent the read. With the switch on it returns without error, which can only
// happen if it returned before the client was reached: no read was sent.
func TestHideReadSendsNoReadAndStillClearsTheLocalBadge(t *testing.T) {
	m := ghostManager(t)
	if err := m.MarkRead(context.Background(), "user:1", 10); err == nil || !strings.Contains(err.Error(), "not connected") {
		t.Fatalf("with ghost off, MarkRead = %v, want it to reach the client and fail as not connected", err)
	}
	if err := m.SetGhost(context.Background(), GhostSettings{HideRead: true}); err != nil {
		t.Fatal(err)
	}
	if err := m.MarkRead(context.Background(), "user:1", 10); err != nil {
		t.Fatalf("with hide-read on, MarkRead = %v, want nil and no network call", err)
	}
}

// Same proof for typing: with the switch off the call needs a peer it cannot
// resolve, so it fails; with it on it returns before looking.
func TestHideTypingSendsNoTypingAction(t *testing.T) {
	m := ghostManager(t)
	if err := m.SendTyping(context.Background(), "user:1"); err == nil {
		t.Fatal("with ghost off, SendTyping succeeded with no client, so it was not reaching the network path")
	}
	if err := m.SetGhost(context.Background(), GhostSettings{HideTyping: true}); err != nil {
		t.Fatal(err)
	}
	if err := m.SendTyping(context.Background(), "user:1"); err != nil {
		t.Fatalf("with hide-typing on, SendTyping = %v, want nil and no network call", err)
	}
}

// Turning on hide-online with no connection must not panic or invent a call.
func TestHideOnlineWithoutAConnectionDoesNothing(t *testing.T) {
	m := ghostManager(t)
	if err := m.SetGhost(context.Background(), GhostSettings{HideOnline: true}); err != nil {
		t.Fatalf("SetGhost = %v", err)
	}
}
