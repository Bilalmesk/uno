package tg

import "testing"

// The microphone is on in the capability the page reads, and that is pinned here
// so turning it off is a deliberate act rather than a one-line drift - the same
// rule in both directions, since it was turned on once with the send path
// broken, and every voice note was discarded as "the conversation changed"
// before it reached the API.
//
// What is proven before this switch is thrown: test/ui/voice-send.js drives the
// real send path with only the microphone faked, and shows a note recorded in a
// chat reaching the upload API addressed to that chat, a note never posted into
// a chat the person navigated to, and a recorder that cannot be built releasing
// the device. What is not proven here is Telegram's side of an audio upload, so
// the first real note is worth sending in Saved Messages.
//
// Turn it off if the send path changes shape again, and say in the change what
// the harness no longer covers.
func TestVoiceCaptureStaysOn(t *testing.T) {
	var m Manager
	if !m.Status().Caps["voice"] {
		t.Fatal("voice capture is off: turning it off is deliberate, so say why in the change and keep test/ui/voice-send.js green")
	}
}
