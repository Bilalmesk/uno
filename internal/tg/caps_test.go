package tg

import "testing"

// The microphone is on. What makes that safe is the shell's permission policy
// (shell/src/main.rs, install_permission_policy): our own page may have the
// microphone and nothing else may have anything, so the capability cannot be
// exercised by a page that is not ours.
//
// This fails if the capability is off, which is the point: turning the
// microphone back off after the policy is in place would be a silent regression
// that no other test would catch, and the page would simply stop drawing the
// button again.
func TestVoiceCaptureOn(t *testing.T) {
	var m Manager
	enabled, present := m.Status().Caps["voice"]
	if !present {
		t.Fatal("the voice capability is not declared at all; the page reads its absence as off")
	}
	if !enabled {
		t.Fatal("the voice capability is off; the microphone is hidden and nothing else will say so")
	}
}
