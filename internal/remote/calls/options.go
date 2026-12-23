package calls

import (
	"crypto/rand"
	"io"

	"github.com/gotd/log"
)

// Options configures a Client.
type Options struct {
	// Logger is used for diagnostics. Defaults to a no-op logger.
	Logger log.Logger
	// Random is the entropy source for DH exponents. Defaults to crypto/rand.
	Random io.Reader
	// DisablePublicSTUN omits the built-in public STUN fallback from 1:1
	// calls. Telegram-provided ICE endpoints are retained, even if empty.
	DisablePublicSTUN bool
}

func (o *Options) setDefaults() {
	if o.Logger == nil {
		o.Logger = log.Nop
	}
	if o.Random == nil {
		o.Random = rand.Reader
	}
}
