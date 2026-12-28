package calls

import (
	"fmt"
	"strings"

	"github.com/gotd/td/tg"

	"uno/internal/diag"
)

// noteCall records one line of a call's story where a normal install keeps it.
//
// Everything else in this package logs at Debug, and the core runs at Warn, so
// a failed call on a release build used to leave nothing behind. These lines go
// to diag.Add - the ring the support paste reads - at Warn: what Telegram
// offered, whether a relay candidate existed, whether the media ever crossed
// one, and the stage the call stopped at.
//
// No addresses, no peer identities: counts, kinds and state names only.
func noteCall(stage string, fields ...string) {
	msg := stage
	if len(fields) > 0 {
		msg = stage + ": " + strings.Join(fields, ", ")
	}
	diag.Add(diag.LevelWarn, "call", "", msg)
}

// offeredLine describes what Telegram put in front of us for this call.
// The transport is relay-only, so a call with no TURN endpoint cannot start:
// that fact belongs in the paste rather than in an error a person has to guess at.
func offeredLine(conns []tg.PhoneConnectionClass) string {
	turn, reflectors := relayEndpoints(conns)
	return fmt.Sprintf("connections=%d relay=%d reflector=%d relay_available=%t policy=relay-only",
		len(conns), turn, reflectors, turn > 0)
}
