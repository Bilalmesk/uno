//go:build !calls_on && !calls_hold

package tg

import "testing"

func TestOutgoingCallsEnabledInNormalBuild(t *testing.T) {
	if !outgoingCallsEnabled || outgoingCallsBuild != "uno-calls-build=normal-enabled" {
		t.Fatal("normal calling build marker or capability is wrong")
	}
	m := &Manager{state: StateReady, self: &Self{ID: 42}}
	if m.Status().Caps["outgoing_calls"] {
		t.Fatal("normal build advertised outgoing calls without a verified connected account")
	}
}
