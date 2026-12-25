//go:build calls_on

package tg

import "testing"

// The tag is the only thing that turns calling on, so a build that carries it
// must say so: a flag that stays false under its own tag is a build nobody can
// try a call from.
func TestOutgoingCallsEnabledByTheCallsTag(t *testing.T) {
	if !outgoingCallsEnabled {
		t.Fatal("a build with -tags calls_on still held outgoing calls")
	}
}
