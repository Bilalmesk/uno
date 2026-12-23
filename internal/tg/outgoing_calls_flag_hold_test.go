//go:build !calls_on

package tg

import "testing"

// A build with no tags, or with any tag other than calls_on, must not advertise
// outgoing calls: this file is compiled for all of them, so a feature tag added
// later is held here rather than discovered in a release.
func TestOutgoingCallsHeldWithoutTheCallsTag(t *testing.T) {
	if outgoingCallsEnabled {
		t.Fatal("a build without -tags calls_on advertised outgoing calls")
	}
	m := &Manager{state: StateReady, self: &Self{ID: 42}}
	if m.Status().Caps["outgoing_calls"] {
		t.Fatal("a build without -tags calls_on advertised outgoing calls in its capabilities")
	}
}
