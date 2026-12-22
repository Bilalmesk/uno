package tg

import "testing"

// Normal builds stay held until the permission policy and pending recorder
// lifecycle are independently verified. Synthetic fixtures may opt in.
func TestVoiceCaptureHeld(t *testing.T) {
	var m Manager
	enabled, present := m.Status().Caps["voice"]
	if !present || enabled {
		t.Fatalf("expected explicit voice hold, got enabled=%v present=%v", enabled, present)
	}
}
