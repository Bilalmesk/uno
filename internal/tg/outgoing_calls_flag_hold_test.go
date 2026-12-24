//go:build !calls_on

package tg

import "testing"

func TestNormalActivationCandidateAdmission(t *testing.T) {
	if !outgoingCallsEnabled || outgoingCallsBuild != "uno-calls-build=normal-enabled" {
		t.Fatal("normal activation candidate was not compiled")
	}
	m := &Manager{state: StateReady, self: &Self{ID: 42}}
	if m.Status().Caps["outgoing_calls"] {
		t.Fatal("normal activation admitted an unverified or disconnected account")
	}
}
