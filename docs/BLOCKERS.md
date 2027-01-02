# Parity blockers and verification limits

* **Signaling interoperability** — Exercise the 1 MiB inbound limit with
  controlled voice and video peers. The ceiling applies to the encoded wire
  packet. The receive queue is bounded separately. Keep protocol V2 until
  SCTP negotiation and teardown are verified. Neither path permits direct media.

* **Returning from two-step sign-in** — Back discards the local pending
  sign-in without issuing an account operation. Test starting a different
  phone or QR sign-in on Telegram's test servers after this transition.
  Changing or removing a password can affect Telegram Passport data.
  Keep destructive reset and removal separate from ordinary navigation.

* **Two-step challenge refresh** — A real expired challenge and server
  throttling have only been simulated. Confirm on Telegram's test network
  with a disposable two-step account. Do not deliberately trigger rate
  limits or use a personal account. No recovery or reset is attempted.

* **Live group defaults** — Verify readback against a disposable supergroup,
  especially Telegram normalization of grouped media flags. The API replaces
  the entire default policy and offers no atomic comparison with the previous
  policy. Uno checks a fresh revision before writing and verifies the result
  afterwards. Do not retry an uncertain result. Legacy blanket restrictions,
  timed policies, unavailable defaults and inconsistent text/preview states
  stay outside this editor. Basic groups and individual exceptions need
  separate flows.

* **Scheduled call reminders** — Web A sends a subscription RPC separately
  from joining. Its call builder projects TURN passwords only on the phone
  call connection path. Keep group media disabled. A disposable Telegram
  test group and another test user must verify subscription persistence,
  actual notification delivery, cancellation and a reschedule during a write.
  Uno verifies the current schedule before sending and reads back the result.
  Telegram may still change the schedule between those requests.

* **Live ban and unban** — Needs a controlled test supergroup with an
  administrator and disposable member accounts. Verify timed expiry,
  unbanning without rejoining, loss of rights and confirmation after a
  timeout. Telegram can change membership between the final read and the
  write. Uno checks immediately before sending and never retries the edit.

* **Live invite creation** — Requires a controlled test channel or supergroup
  and a verified account with invite rights. Test the returned constraints,
  approval behavior and cleanup there. No real invitation was generated.

* **Live sign-in** — No isolated Telegram test account with a second authorized
  device was supplied for approving QR codes. Do not substitute a personal
  session. Test the flow with synthetic responses and verify scan, migration
  and two-step sign-in on the test network separately.
* **Live calls** — Local TURN, fake credentials and synthetic media can test
  transport policy. Real Telegram relay availability and hardware audio and
  video remain unverified. Relays necessarily see the network addresses of
  connections to them. The peer must never receive the local or NAT address.
* **Live administrator data** — An isolated test channel, a verified administrator
  and a second test user are needed to confirm permissions, actor names,
  event ordering, filtering and refusal after admin removal. No personal session
  was used. Keep deleted message bodies and invite URLs out of log responses.
  Before adding previews, check protected-content rules, redaction and access
  revocation with a private fixture. The current log returns summaries only.
* **Group media** — Uno's pinned transport is one-to-one only. A group
  transport must prove relay-only ICE, redacted signaling and refusal without
  a working relay, including on reconnect and screen sharing. Keep joining
  disabled until those checks pass. Group management can proceed separately.
  The installed gotd/td v0.180.0 `telegram/calls/group_connection.go:61-77`
  configures two public STUN servers and no relay-only policy. Web A
  `src/lib/vibecalls/group/groupCall.ts:1127-1138,1290-1296,1349-1353`
  creates a default peer connection for both media and presentation. Neither
  is an acceptable transport for Uno. The profile uses a metadata RPC only.
* **Local compiler capacity** — Compiling the generated gotd package on
  the desktop stalled under memory pressure. Local compiler runs were stopped.
  Use the Linux race suite and Windows build in GitHub Actions for Go results.
* **Live administrator edits** — Verify promotion, title clearing, the
  channel and forum rights offered, rejection of stale rosters and dismissal
  on a disposable Telegram test group. The RPC replaces a complete grant set
  without a server-side comparison. Re-read the actor and target first.
  Keep unsupported rights and ownership transfer outside this editor.
* **Group ICE credentials** — Web A `src/lib/vibecalls/types.ts:50-73,94-126`
  distinguishes group ICE descriptions from individual call TURN credentials.
  A server candidate or ICE password alone cannot authorize a local relay
  allocation. Prove both media and presentation paths with direct egress
  denied and with TURN lost during use. Never retry via a direct route.
* **Registration and recovery** — Verify terms prompts, expired challenges
  and reset warnings with synthetic fixtures first. No account was created,
  reset or recovered. Live checks need isolated test credentials and a
  controlled recovery destination. Never substitute a personal session.

## Temporary member restrictions

Only eligible ordinary members in the first 200 recent results can receive
new limits. Exclude paid memberships and existing exceptions. Offer finite
presets until lifting an exception is supported. Telegram can change roles
or defaults between the final checks and the write. Acceptance does not
verify enforcement or expiry. Both need controlled test accounts with an
admin and a member in a test supergroup. No personal accounts used.

## Login code delivery

No controlled Telegram test number and credentials were available for live
resend, voice delivery or expiration. Use anonymous HTTP fixtures for the
browser and synthetic sent-code objects for the manager. The current
challenge stays in memory. Restarting Uno requires a fresh sign-in.

## Call negotiation and mute verification

Synthetic tracks prove local detach and restore. Live remote playback,
device removal and legacy fingerprint interoperability require controlled
peers and physical devices. Keep single-generation ICE until a restart can
prove renewed TURN allocation without a direct path. No screen sharing
or group media was enabled.
