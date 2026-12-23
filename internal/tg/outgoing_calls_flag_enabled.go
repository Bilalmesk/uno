//go:build calls_on

package tg

// The one build that advertises outgoing calls: a build made with
// `-tags calls_on`, which the release pipeline never passes. It exists so the
// owner can try a real call from a binary of his own while the installer
// everyone downloads cannot dial at all.
const outgoingCallsEnabled = true
