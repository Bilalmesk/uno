//go:build calls_on

package tg

// The one build that advertises outgoing calls: a build made with
// `-tags calls_on`, which the release pipeline never passes. It exists so the
// owner can try a real call from a binary of his own while the installer
// everyone downloads cannot dial at all.
const outgoingCallsEnabled = true

// The stamp a calls build carries, and a release does not. The compiler cannot
// drop it: it is returned in Status() and serialised to the page.
const outgoingCallsBuild = "uno-calls-build=calls_on"
