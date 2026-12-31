# Parity blockers and verification limits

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
* **Group media** — Uno's pinned transport is one-to-one only. A group
  transport must prove relay-only ICE, redacted signaling and refusal without
  a working relay, including on reconnect and screen sharing. Keep joining
  disabled until those checks pass. Group management can proceed separately.
