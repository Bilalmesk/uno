//go:build uno_call_stun_prototype

package tg

import (
	"github.com/gotd/td/telegram/calls"
	"github.com/gotd/td/tg"
)

// Compiles only against the reviewed pinned opt-out patch. This is a local
// synthetic-test build tag, not an application setting or release feature.
const callTransportEnabled = true

func newOutgoingCallClient(api *tg.Client) *calls.Client {
	return calls.NewClient(api, calls.Options{DisablePublicSTUN: true})
}
