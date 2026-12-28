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
	want := "connections=2 turn_offered=0 turn_usable=0 reflector=1 relay_available=false policy=relay-only"
	if got != want {
		t.Fatalf("offeredLine = %q, want %q", got, want)
	}
	if strings.Contains(got, "1.2.3.4") || strings.Contains(got, "5.6.7.8") {
		t.Fatalf("offeredLine leaked an address: %q", got)
	}
}

// The discriminator for the two counts: Telegram can offer a TURN entry that
// relayServers will refuse, because pion rejects the gatherer without
// credentials. Offered is not usable, and only usable decides whether a call
// can start.
func TestOfferedLineSeparatesOfferedFromUsableRelay(t *testing.T) {
	credentialless := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "9.9.9.9", Port: 3478},
	}
	got := offeredLine(credentialless)
	if !strings.Contains(got, "turn_offered=1") {
		t.Fatalf("offeredLine = %q, want turn_offered=1", got)
	}
	if !strings.Contains(got, "turn_usable=0") || !strings.Contains(got, "relay_available=false") {
		t.Fatalf("offeredLine = %q, want an offered TURN entry with no credentials to read as unusable", got)
	}
	if len(relayServers(credentialless)) != 0 {
		t.Fatalf("relayServers accepted an entry it is meant to reject; the fixture no longer proves the point")
	}

	usable := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "9.9.9.9", Port: 3478, Username: "u", Password: "p"},
	}
	got = offeredLine(usable)
	if !strings.Contains(got, "turn_usable=1") || !strings.Contains(got, "relay_available=true") {
		t.Fatalf("offeredLine = %q, want a credentialed TURN entry to read as usable", got)
	}
	if got := offeredLine(usable); strings.Contains(got, "9.9.9.9") || strings.Contains(got, "u:p") {
		t.Fatalf("offeredLine leaked an address or credential: %q", got)
	}
}
