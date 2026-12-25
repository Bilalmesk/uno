//go:build calls_on && !calls_hold

package tg

// Explicit manual verification build: still distinct from the normal untagged
// build and not a release artifact. Combining opposing tags is unsupported.
const outgoingCallsEnabled = true

// The stamp a manual calls build carries, and an untagged release does not. The compiler cannot
// drop it: it is returned in Status() and serialised to the page.
const outgoingCallsBuild = "uno-calls-build=calls_on"
