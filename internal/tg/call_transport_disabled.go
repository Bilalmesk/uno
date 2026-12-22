//go:build !uno_call_stun_prototype

package tg

import (
	"github.com/gotd/td/telegram/calls"
	"github.com/gotd/td/tg"
)

// The public STUN hold applies to every normal build.
const callTransportEnabled = false

func newOutgoingCallClient(*tg.Client) *calls.Client { return nil }
