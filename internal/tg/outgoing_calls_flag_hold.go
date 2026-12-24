//go:build !calls_on

package tg

// Activation candidate for independent verification only. This proof branch
// enables normal (untagged) admission so the actual product path can be tested.
// Main and the existing release artifact guard remain held. Never publish this
// candidate or infer an actual Telegram call from synthetic tests.
const outgoingCallsEnabled = true

// The normal-enabled candidate is intentionally distinguishable from both the
// held release and the separate explicit calls_on verification build.
const outgoingCallsBuild = "uno-calls-build=normal-enabled"
