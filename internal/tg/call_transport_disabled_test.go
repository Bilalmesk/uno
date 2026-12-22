//go:build !uno_call_stun_prototype

package tg

import (
	"errors"
	"testing"
)

func TestUnpatchedOutgoingTransportHeld(t *testing.T) {
	ready := (&Manager{state: StateReady, self: &Self{ID: 42}, canCall: true}).Status()
	if ready.OutgoingCallsReady || !ready.CanCall {
		t.Fatalf("held transport must not advertise outgoing capture or change phone sign-in: %+v", ready)
	}
	// A zero manager has no store or client. The hold must be checked before
	// either is accessed, regardless of the requested media.
	for _, video := range []bool{false, true} {
		if _, err := (&Manager{}).StartOutgoingCall(t.Context(), "id", "42", "user:8", video, "offer"); !errors.Is(err, ErrCallUnavailable) {
			t.Fatalf("ordinary build allowed an outgoing call: %v", err)
		}
	}
}
