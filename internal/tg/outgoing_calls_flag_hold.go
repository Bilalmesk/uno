//go:build !calls_on

package tg

// Release hold: the remote STUN opt-out is wired below, but normal builds stay
// fail closed until actual product-path and native call safety evidence are
// independently reviewed. Synthetic tests use only isolated fixtures.
//
// `calls_on` is the only tag that lifts this. Any other build tag - or none -
// compiles this file, because its constraint is the negation, so a future
// feature tag cannot turn calling on by accident.
const outgoingCallsEnabled = false

// The build's calling state, as a string that lives in the binary's own bytes.
// A release is proved not to carry the calls build by looking for the other one,
// and a person can see which build they are running.
const outgoingCallsBuild = "uno-calls-build=hold"
