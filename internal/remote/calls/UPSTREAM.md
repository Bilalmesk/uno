# Pinned direct-call transport

Source: https://github.com/gotd/td/tree/v0.180.0/telegram/calls (MIT,
see LICENSE). The root module remains pinned to gotd/td v0.180.0 and
go.sum (module h1:elaCV/+HNJQgn9x2pTuDXdPNMuDby7rAclPJxa/2JGc=). The
checked-in upstream.patch and CI compare verify the copy against the pinned
module before testing. This private package copies only the direct 1:1 call implementation;
group-call files are intentionally excluded. The original signaling, DH,
media and incoming-call logic are unchanged. Some standard-library-only
upstream tests are retained; product-path tests live in internal/tg.

Changes from that tag:
- Options.DisablePublicSTUN is propagated to every 1:1 Conn constructed
  by Client.startCall. The ICE gatherer omits the two hardcoded Google
  STUN URLs when enabled, preserving Telegram-supplied STUN/TURN.
- Existing virtual test transport remains host-only.
- LocalICEGatheringComplete exposes only gathering completion for
  isolated product-path validation; it does not expose any addresses.
- Uno always selects DisablePublicSTUN at newRemoteCallClient.

Do not update this copy silently when updating gotd. Review upstream changes,
rerun the isolated product-path proof and migrate back to upstream when the
option becomes available there. No relay-only calls or public call activation
are implied by this patch. Telegram-issued endpoints and direct peer ICE may
still expose IP addresses; this removes only the hardcoded public fallback.
