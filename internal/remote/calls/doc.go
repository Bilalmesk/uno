// Package calls implements Telegram 1:1 phone calls (the tgcalls "v2"
// protocol) on top of the gotd/td MTProto client.
//
// A phone call has two halves:
//
//   - Signaling, carried over MTProto: the Diffie-Hellman key exchange
//     (phone.requestCall / acceptCall / confirmCall), reflector/STUN/TURN
//     endpoint discovery and the encrypted control channel
//     (phone.sendSignalingData / updatePhoneCallSignalingData).
//   - Media, carried over an ICE/DTLS/SRTP connection negotiated through the
//     signaling channel, relayed through Telegram's own TURN endpoint.
//
// This package owns all of the signaling half and drives a
// [github.com/pion/webrtc/v4] transport for the media half. The media engine
// (audio/video encoding) is intentionally left to the caller: outgoing media
// is written as RTP to the local tracks exposed by [Conn.AudioTrack] and
// [Conn.VideoTrack], and incoming media is delivered as
// [github.com/pion/webrtc/v4.TrackRemote] values through [Conn.OnTrack].
//
// # Connectivity
//
// Calls are relay-only. The transport gathers relay candidates through the TURN
// endpoints Telegram issues for the call and emits nothing else: no host
// candidate and no server-reflexive candidate ever reaches the peer, so the
// other participant never learns this machine's address. The peer's own direct
// candidates are ignored for the same reason.
//
// A call with no usable relay endpoint is refused with [ErrNoRelay]. It is not
// retried over a direct connection, because a direct path is exactly the
// disclosure this package exists to prevent.
//
// Telegram also offers endpoints served by its custom "reflector" protocol
// (tgcalls ReflectorPort), which is not RFC TURN. Those are counted and named in
// the refusal but not used: an endpoint list with reflectors and no turn entry
// has no path this package can take, and says so instead of dialling directly.
//
// # Signaling protocol
//
// This package speaks the tgcalls "V2" signaling protocol (sequenced,
// uncompressed). It advertises only the library versions that select V2; it
// does not implement "V3" (gzip + SCTP-tunneled signaling).
//
// # Usage
//
// Create a [Client] bound to a *tg.Client invoker, register it on the update
// dispatcher, then place or answer calls:
//
//	calls := calls.NewClient(tg.NewClient(invoker), calls.Options{})
//	calls.Register(dispatcher)
//
//	calls.OnIncoming(func(in *calls.IncomingCall) {
//		conn, err := in.Accept(ctx)
//		// ... use conn ...
//	})
//
//	conn, err := calls.Request(ctx, inputUser)
//
// The returned [Conn] reports connectivity through OnConnected/OnDisconnected
// and exposes the negotiated media tracks.
//
// White-box note: the wire formats (DH key derivation, the signaling
// EncryptedConnection AES-CTR scheme and the JSON control messages) are
// reimplemented from the official tgcalls reference and verified against it;
// no third-party Go implementation is reused.
package calls
