package server

import "testing"

// The upload cap is the free-account ceiling and nothing in the app may raise it.
// A local "premium look" once claimed to leave it alone in a commit message with
// no test behind the claim; this is that test.
func TestUploadCapStaysAtTheFreeAccountValue(t *testing.T) {
	if maxUploadBytes != 64<<20 {
		t.Fatalf("maxUploadBytes = %d, want 64 MiB: a free account cannot send more, so the app must not pretend otherwise", maxUploadBytes)
	}
	// The base64 form is derived from the cap, and a change to one without the
	// other is how an upload gets refused after the file was read.
	if maxUploadB64 < maxUploadBytes {
		t.Fatalf("maxUploadB64 = %d is smaller than the cap %d", maxUploadB64, maxUploadBytes)
	}
}
