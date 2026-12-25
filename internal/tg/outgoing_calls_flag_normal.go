//go:build !calls_on && !calls_hold

package tg

// Normal untagged builds may offer outgoing calls, but only through the
// verified manager/account, exact eligible peer and native consent gates.
// This is an intentional activation change; the actual remote path has
// isolated STUN proof and native synthetic device/profile lifecycle proof.
// Live two-account Telegram interoperability has not been verified.
const outgoingCallsEnabled = true
const outgoingCallsBuild = "uno-calls-build=normal-enabled"
