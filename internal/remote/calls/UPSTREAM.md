# Pinned direct-call transport

Source: https://github.com/gotd/td/tree/v0.180.0/telegram/calls (MIT,
see LICENSE). The root module remains pinned to gotd/td v0.180.0 and
go.sum (module h1:elaCV/+HNJQgn9x2pTuDXdPNMuDby7rAclPJxa/2JGc=). The
checked-in upstream.patch and CI compare verify the copy against the pinned
module before testing. This private package copies only the direct 1:1 call implementation;
group-call files are intentionally excluded. The original signaling format, DH,
media and incoming-call logic are unchanged. Some standard-library-only
upstream tests are retained; product-path tests live in internal/tg.

Changes from that tag:
- Announce camera activity according to the outgoing call mode. Voice
  calls and incoming connections default to inactive video. This only
  describes the initial mode, not subsequent browser control changes.
- Check the full channel list before storing stream identifiers. Reject
  duplicate streams, malformed codecs and invalid retransmission links.
- Validate peer ICE credentials, DTLS roles and SHA-2 fingerprint formatting
  before consuming queued relay candidates. Certificate checks stay in Pion.
- Bound ICE relay silence to approximately 20 seconds (5 seconds to
  disconnected and another 15 to failed). Both endpoints must signal
  transport loss without attempting a direct route.
- Ignore absent updates and inbound signaling packets over 1 MiB before
  decoding in either direction. Uno also checks the size before retaining
  an independent copy in the 64-entry outgoing call queue.
- Calls are relay-only. relayServers returns only the phoneConnectionWebrtc
  entries flagged turn, the gatherer is pinned to ICETransportPolicyRelay, and
  Conn.sendCandidate drops non-relay candidates and clears the related endpoint
  (RFC 8839 §5.1: address-family wildcard and port 9) on the serialized copy.
  The actual relay transport and gathered candidate are untouched. The hardcoded Google STUN
  URLs are gone with the rest of the STUN list: a STUN server has nothing to
  discover once there is no server-reflexive candidate.
- Options.DisablePublicSTUN is removed. It existed to switch a fallback off; with
  relay-only there is no fallback to switch.
- A call with no usable relay endpoint is refused with ErrNoRelay instead of
  gathering direct candidates. Conn.Gathered and Conn.RelayUnavailable report
  the no-relay case, and Conn.OnRelayUnavailable delivers it.
- callProtocol advertises udp_p2p false and udp_reflector true.
- Incoming ICE signaling is limited to 64 distinct UDP relay endpoints per
  call, including those received before setup. The peer's related addresses
  are discarded. The local gather policy remains relay-only for every peer.
- LocalICEGatheringComplete exposes only gathering completion for
  isolated product-path validation; it does not expose any addresses.
- relay.go, relay_call_test.go and relay_only_test.go are Uno's own files, not
  upstream ones: the CI compare copies upstream files and applies this patch, and
  it skips them for that reason.
- relay_call_test.go runs a real TURN server on loopback and connects two
  relay-only Conn instances through it. Every other proof in this package is a
  refusal or a negative, and a transport that refused every call would pass all
  of them. pion/turn/v5 was already in the module graph through pion/webrtc; it
  is a direct requirement because of this fixture.

Do not update this copy silently when updating gotd. Review upstream changes,
rerun the isolated product-path proof and migrate back to upstream when the
option becomes available there. Relay-only routing and related-endpoint
redaction are distinct checks; the relay still sees both ends of the call.
