package tg

import "testing"

// The browser voice harness opts in with synthetic devices. Normal builds must
// not opt in until delayed capture and keyboard cancellation are safe.
func TestVoiceCaptureHeld(t *testing.T) {
	var m Manager
	enabled, present := m.Status().Caps["voice"]
	if !present || enabled {
		t.Fatalf("expected explicit voice hold, got enabled=%v present=%v", enabled, present)
	}
}
