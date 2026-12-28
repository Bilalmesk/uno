package calls

import (
	"strings"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/diag"
)

func TestNoteCallLandsInThePasteRing(t *testing.T) {
	diag.Reset()
	t.Cleanup(diag.Reset)

	noteCall("offered", "connections=1", "relay_available=false")

	entries := diag.Entries()
	if len(entries) == 0 {
		t.Fatal("noteCall left nothing in the diag ring")
	}
	last := entries[len(entries)-1]
	if last.Op != "call" {
		t.Fatalf("op = %q, want %q", last.Op, "call")
	}
	if last.Level != diag.LevelWarn.String() {
		t.Fatalf("level = %q, want %q: a call line has to survive the default Warn level", last.Level, diag.LevelWarn.String())
	}
	if last.Peer != "" {
		t.Fatalf("peer = %q, want empty: the summary carries no identity", last.Peer)
	}
	if !strings.HasPrefix(last.Msg, "offered: ") {
		t.Fatalf("msg = %q, want it to start with the stage", last.Msg)
	}
}

// A call Telegram offers no TURN endpoint for cannot start, because the
// transport is relay-only. The summary has to say so; that is the difference
// between "the call failed" and "Telegram offered no relay".
func TestOfferedLineNamesAMissingRelay(t *testing.T) {
	noRelay := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Stun: true, IP: "1.2.3.4", Port: 3478},
		&tg.PhoneConnection{IP: "5.6.7.8", Port: 443, PeerTag: []byte{1, 2, 3, 4}},
	}
	got := offeredLine(noRelay)
	want := "connections=2 relay=0 reflector=1 relay_available=false policy=relay-only"
	if got != want {
		t.Fatalf("offeredLine = %q, want %q", got, want)
	}
	if strings.Contains(got, "1.2.3.4") || strings.Contains(got, "5.6.7.8") {
		t.Fatalf("offeredLine leaked an address: %q", got)
	}

	withRelay := append(noRelay, &tg.PhoneConnectionWebrtc{Turn: true, IP: "9.9.9.9", Port: 3478})
	if got := offeredLine(withRelay); !strings.Contains(got, "relay_available=true") {
		t.Fatalf("offeredLine with a TURN endpoint = %q, want relay_available=true", got)
	}
}
