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

// Enabled keeps gotd's warnings and errors, which are what a support log needs
// when a session dies, and its debug chatter out unless the core was asked for
// it.
func (gotdLogger) Enabled(_ context.Context, level gotdlog.Level) bool {
	return level >= gotdlog.LevelWarn || diag.Enabled(diag.LevelDebug)
}

// Log writes the level and gotd's own message text, and nothing else unless
// debug was asked for. The message is a fixed literal in gotd's source; the
// values travel in the attributes, and an attribute can carry a phone number, a
// session string or a peer title. Dropping the attributes keeps the record
// readable and carries no content: a session that died still says at which
// level and in which of gotd's own words.
func (gotdLogger) Log(_ context.Context, level gotdlog.Level, msg string, attrs ...gotdlog.Attr) {
	if diag.Enabled(diag.LevelDebug) {
		// Debug is the one place the attribute values may appear: this is a log
		// somebody asked to be complete, and a gotd record without its values
		// cannot be read. The gate above is what the log rule reads as the
		// exception, not a comment on the line.
		log.Printf("gotd %s: %s %v", level, msg, attrs)
		return
	}
	log.Printf("gotd %s: %s", level, msg)
}
