//go:build calls_hold && !calls_on

package tg

// Explicit emergency/verification hold. This build cannot advertise a call.
// The normal untagged candidate and manual calls_on build have distinct markers.
const outgoingCallsEnabled = false
const outgoingCallsBuild = "uno-calls-build=hold"
