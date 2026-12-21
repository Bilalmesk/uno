package tg

import (
	"context"
	"log"

	gotdlog "github.com/gotd/log"

	"uno/internal/diag"
)

// gotdLogger sends gotd's own records to the same log the rest of the core
// writes to. gotd logs nothing by default, so a failed start used to leave an
// almost empty log and nothing to read afterwards.
type gotdLogger struct{}

// Enabled keeps gotd's debug chatter out unless the core was asked for it:
// the errors and warnings are what a support log needs.
// A record from gotd itself is written only when the core was asked for debug.
// The log is what leaves the machine when someone copies diagnostics, and
// gotd's lines describe its own internals rather than anything this app did, so
// they are off unless the person asked for them.
func (gotdLogger) Enabled(_ context.Context, _ gotdlog.Level) bool {
	return diag.Enabled(diag.LevelDebug)
}

// Log writes the level and gotd's own message text, and nothing else. The
// message is a fixed literal in gotd's source; the values travel in the
// attributes, and an attribute can carry a phone number, a session string or a
// peer title. Those are dropped, which is why the allowlist here is the message
// text alone.
func (gotdLogger) Log(_ context.Context, level gotdlog.Level, msg string, _ ...gotdlog.Attr) {
	log.Printf("gotd %s: %s", level, msg)
}
