package tg

import (
	"testing"

	"github.com/gotd/td/telegram"
)

func TestSessionConnectionRejectsPreviousGenerationWithSameAccount(t *testing.T) {
	session := newSessionConnection()
	if got := session.token(); got != "" {
		t.Fatalf("new connection unexpectedly ready: %q", got)
	}
	session.update(telegram.ConnectionStateReady)
	first := session.token()
	if first == "" {
		t.Fatal("ready primary connection has no generation")
	}
	session.update(telegram.ConnectionStateDisconnected)
	if got := session.token(); got != "" {
		t.Fatalf("disconnected generation still valid: %q", got)
	}
	session.update(telegram.ConnectionStateConnecting)
	if got := session.token(); got != "" {
		t.Fatalf("connecting generation unexpectedly valid: %q", got)
	}
	session.update(telegram.ConnectionStateReady)
	if next := session.token(); next == "" || next == first {
		t.Fatalf("reconnect reused generation: %q", next)
	}
	replacement := newSessionConnection()
	replacement.update(telegram.ConnectionStateReady)
	if replacement.token() == first || replacement.token() == session.token() {
		t.Fatal("new client reused a previous connection generation")
	}
}
