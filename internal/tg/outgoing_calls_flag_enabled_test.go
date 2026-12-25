//go:build calls_on && !calls_hold

package tg

import "testing"

// Explicit manual build remains enabled and separately identifiable.
func TestOutgoingCallsEnabledByTheCallsTag(t *testing.T) {
	if !outgoingCallsEnabled || outgoingCallsBuild != "uno-calls-build=calls_on" {
		t.Fatal("a build with -tags calls_on still held outgoing calls")
	}
}
