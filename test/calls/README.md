# Outgoing direct calls: opt-out prototype (not a release)

Stacked on #379, this is a bounded experiment against gotd/td v0.180.0.
The owner's hold is **not lifted**. The normal Uno build refuses outgoing
calls in the core before it opens media or signals Telegram. The
`uno_call_stun_prototype` build tag is for isolated synthetic tests only:
it requires the exact patched gotd API, and an ordinary build does not
enable it. There is deliberately no go.mod replacement, new dependency,
workflow change, release, or live call.

## Source changes

`gotd-v0.180.0-public-stun.patch` is a small MIT-licensed upstream patch
against [gotd v0.180.0](https://github.com/gotd/td/tree/v0.180.0/telegram/calls).
The original module license is retained in the temporary module copy.
`calls.Options.DisablePublicSTUN` flows through `Client.newCallConn` to
`Conn.open` and its actual ICE gatherer options. The default for other
gotd consumers is unchanged. Uno's prototype explicitly opts out.
Telegram-issued IPv4/IPv6 STUN/TURN endpoints and credentials are unchanged;
an empty or unsupported-reflector list stays empty, with no public fallback.
This is not a change to DH, signaling encryption, codecs or relay protocols.
It cannot guarantee connectivity under restrictive NATs, does not implement
Telegram's reflector relay, and direct calls can expose the caller's IP to
the peer.

## Verification

From the Uno root on a runner with Go 1.26.12, git, Python 3 and Bash:

```sh
bash test/calls/verify.sh
```

The script checks the module against Uno's pinned go.sum, copies it to a
temporary directory, applies the patch with an exact check, tests the normal
hold, tests the actual gatherer input (default and opt-out, empty, reflector,
TURN-only, IPv4/IPv6), compiles Uno's tagged prototype and exercises canceled
and ready synthetic dial paths. It also mutates the opt-out branch to restore
the defaults and requires an assertion failure, not a build error.
No network requests to Telegram or media devices are involved. Dependency
downloads may be required.

For the production gatherer network test, run on Linux with unprivileged
user/mount/network namespaces, iproute2 and a dummy interface available:

```sh
bash test/calls/verify.sh --network
```

This must execute in a new isolated namespace without a default route. It
starts a local DNS sink and a local UDP STUN sink, verifies that the DNS
observer works, invokes the real `Conn.open` path (not the virtual network
override), and checks that the explicitly supplied endpoint receives STUN
even when it refuses to answer, with no DNS requests for empty/unreachable
configurations. The separate options test verifies TURN-only retention.
The network test cannot silently fall back to the host network if isolation
fails. Its observed DNS/UDP results, native Windows checks, account-switch
capture checks on the actual client, and any subsequent security review are
required before asking the owner to reconsider the hold. No live calls.

## Current limitations

Source-level patch applicability was checked against the fetched pinned
upstream files. The authoring environment lacks a working Go compiler, so
Go tests, the deliberate mutation run, and isolated network observations
are not yet recorded as passing. Browser harness execution and native Windows
validation are also outstanding. This is a stacked draft for review; no
production activation is warranted. Profile-panel call shortcuts and
incoming calls remain separate work.
