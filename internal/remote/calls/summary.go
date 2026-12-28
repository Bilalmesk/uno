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
//
// Two different facts live here on purpose. relay_offered counts the TURN
// entries Telegram issued; relay_usable counts the ones relayServers would
// actually configure, which needs a port and credentials, because pion refuses
// the whole gatherer without them. The transport is relay-only, so only the
// usable count decides whether a call can start - reporting the offered count
// as availability would say a call is possible and then refuse it.
func offeredLine(conns []tg.PhoneConnectionClass) string {
	offered, reflectors := relayEndpoints(conns)
	usable := usableTurn(conns)
	return fmt.Sprintf("connections=%d turn_offered=%d turn_usable=%d reflector=%d relay_available=%t policy=relay-only",
		len(conns), offered, usable, reflectors, usable > 0)
}

// usableTurn counts the TURN entries relayServers would configure. It mirrors
// that function's rule rather than calling it, because relayServers expands a
// host into URLs and the count here is of entries.
func usableTurn(conns []tg.PhoneConnectionClass) int {
	n := 0
	for _, conn := range conns {
		w, ok := conn.(*tg.PhoneConnectionWebrtc)
		if !ok || !w.Turn || w.Port <= 0 || w.Username == "" || w.Password == "" {
			continue
		}
		n++
	}
	return n
}
