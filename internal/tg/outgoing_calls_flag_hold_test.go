//go:build calls_hold && !calls_on

package tg

import "testing"

func TestOutgoingCallsHeldByTheHoldTag(t *testing.T) {
	if outgoingCallsEnabled || outgoingCallsBuild != "uno-calls-build=hold" {
		t.Fatal("explicit calls_hold build did not hold calling")
	}
	m := &Manager{state: StateReady, self: &Self{ID: 42}}
	if m.Status().Caps["outgoing_calls"] {
		t.Fatal("a held build advertised outgoing calls")
	}
}
