package calls

import (
	"encoding/hex"
	"fmt"
	"net"
	"net/netip"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-faster/errors"
	"github.com/pion/webrtc/v4"

	"github.com/gotd/td/tg"
)

// MaxInboundSignalBytes bounds the whole wire packet before queueing or decoding.
const MaxInboundSignalBytes = 1 << 20

// ErrNoRelay reports that Telegram did not issue this call a relay endpoint Uno
// can use, so the media path it needs does not exist.
//
// It is a refusal, not a failure to retry. The only other path is a direct one,
// and a direct path puts the local address in front of the other participant,
// which is the thing relay-only exists to prevent. Callers must not answer it by
// allowing host or server-reflexive candidates.
var ErrNoRelay = errors.New("no usable relay endpoint for this call")

// relayServers returns the TURN endpoints Telegram issued for this call.
//
// Telegram hands a call a list of phoneConnection endpoints, and two kinds matter
// here:
//
//   - phoneConnectionWebrtc entries flagged turn. These are RFC TURN servers with
//     a username and password, and they are the only relay pion can allocate
//     through, so they are what this returns.
//   - phoneConnection entries carrying a peer_tag. These are served by Telegram's
//     own "reflector" protocol (tgcalls ReflectorPort), which is not TURN and
//     which this package does not implement. They are counted, not used, so a
//     refusal can say which case it is.
//
// STUN entries are deliberately not returned. A STUN server only reflects the
// address it sees back to the caller: with relay-only ICE there is no
// server-reflexive candidate to discover, and contacting one would tell a third
// party who is talking to whom for no benefit.
// usableRelay is the one admission rule for a TURN entry. It is used both to
// build the gatherer's servers and to count what a person can actually rely on,
// so the count can never promise an endpoint the transport would drop.
//
// A turn entry without credentials cannot be allocated through: pion rejects the
// whole gatherer with "turn server credentials required", which is not a
// refusal and would surface as a broken call instead of an honest one. An entry
// with no host at all produces no URL, so it is just as unusable.
func usableRelay(w *tg.PhoneConnectionWebrtc) bool {
	return w != nil && w.Turn && w.Port > 0 && w.Port <= 65535 &&
		w.Username != "" && w.Password != "" && len(relayHosts(w)) > 0
}

// Telegram supplies literal IPs. Never resolve a hostname or interpret URL
// syntax from either field. A malformed address need not spoil its sibling.
//
// Loopback is admitted here, and remoteRelay admits it for a peer's candidate
// line too. That is one decision in two places, and the reason is the gather
// policy rather than trust: every local candidate on a call is a TURN allocation
// (ICETransportPolicyRelay, the only gather policy in the tree), so a
// connectivity check to a 127.0.0.1 candidate does not leave this machine - it
// goes out through the allocation and the relay server resolves the address.
// Nothing on this host is probed. Refusing loopback here or there was considered
// and removed: it breaks relay_call_test.go, which runs both ends of a call on
// this machine with a TURN server at 127.0.0.1 as the endpoint Telegram would
// have issued, and TestRelayOnlyEncryptedCallCarriesActualRTP is the only
// end-to-end proof that the relay-only transport carries media. If a path is ever
// added that gathers host or server-reflexive candidates, this reasoning stops
// holding on that path and the loopback question comes back at full weight.
func relayHosts(w *tg.PhoneConnectionWebrtc) []string {
	var hosts []string
	for _, raw := range []string{w.IP, w.Ipv6} {
		addr, err := netip.ParseAddr(raw)
		if err != nil || addr.Zone() != "" {
			continue
		}
		addr = addr.Unmap()
		if addr.IsGlobalUnicast() || addr.IsLoopback() {
			hosts = append(hosts, addr.String())
		}
	}
	return hosts
}

func relayServers(conns []tg.PhoneConnectionClass) []webrtc.ICEServer {
	var servers []webrtc.ICEServer
	for _, conn := range conns {
		w, ok := conn.(*tg.PhoneConnectionWebrtc)
		if !ok || !usableRelay(w) {
			continue
		}
		for _, host := range relayHosts(w) {
			addr := net.JoinHostPort(host, strconv.Itoa(w.Port))
			servers = append(servers, webrtc.ICEServer{
				URLs:       []string{"turn:" + addr + "?transport=udp"},
				Username:   w.Username,
				Credential: w.Password,
			})
		}
	}
	return servers
}

// relayEndpoints counts what Telegram actually issued for a call: every
// turn-flagged entry, whether or not this client can use it, and every reflector
// entry, which this package does not implement.
//
// It counts entries, not the server URLs a usable entry expands into. A turn
// entry with no port, or with no credentials, was still issued, and reporting it
// as not offered would understate what arrived; the other direction is covered by
// usableTurn, which counts the entries this client can use. The two are always
// reported side by side so the difference is visible, and neither is derived from
// the other: relayServers expands a dual-address entry into two URLs, which is a
// fact about that entry and not a second endpoint.
//
// The counts are the whole answer to "do we need the reflector protocol at all",
// so every refusal carries them and the first real call says which world we are
// in.
func relayEndpoints(conns []tg.PhoneConnectionClass) (turn, reflectors int) {
	for _, conn := range conns {
		switch c := conn.(type) {
		case *tg.PhoneConnectionWebrtc:
			if c != nil && c.Turn {
				turn++
			}
		case *tg.PhoneConnection:
			reflectors++
		}
	}
	return turn, reflectors
}

// NoRelayError is the refusal, with the endpoint counts that explain it. It is
// still ErrNoRelay for errors.Is, so callers do not have to type-assert to know
// a call was refused rather than broken.
//
// Turn is what Telegram offered and Usable is how many of those this client could
// configure; the message states both, because the sentence it used to print was
// true and could not tell "Telegram sent nothing" from "Telegram sent something
// this client cannot use". The second is the case a person actually needs when
// they paste a refusal into a support thread.
type NoRelayError struct {
	Turn       int
	Usable     int
	Reflectors int
}

func (e *NoRelayError) Error() string {
	return fmt.Sprintf("no usable relay endpoint: Telegram offered %s, %d of which this client can configure, and %s.",
		entryCount(e.Turn, "turn"), e.Usable, entryCount(e.Reflectors, "reflector"))
}

// entryCount renders a count with the unit it counts, which is entries and not
// endpoints: one entry carrying both an IPv4 and an IPv6 address is one endpoint
// that relayServers turns into two URLs, so calling the number an endpoint count
// would be wrong by however many dual-address entries arrived. The window's own
// label for the offered number stays "turn endpoints", which is the label it has
// always had and is not the sentence this builds.
func entryCount(n int, kind string) string {
	if n == 1 {
		return "1 " + kind + " entry"
	}
	return strconv.Itoa(n) + " " + kind + " entries"
}

// Is keeps errors.Is(err, ErrNoRelay) true for every refusal.
func (e *NoRelayError) Is(target error) bool { return target == ErrNoRelay }

// noRelayError reports a call with nothing to relay through.
func noRelayError(conns []tg.PhoneConnectionClass) error {
	offered, reflectors := relayEndpoints(conns)
	// usableTurn is the count relayServers would configure, which is what the
	// refusal has to report beside the offered count.
	return &NoRelayError{Turn: offered, Usable: usableTurn(conns), Reflectors: reflectors}
}

// relayCandidateOnly reports whether a gathered candidate may be sent to the
// peer. A host candidate is the machine's own address and a server-reflexive one
// is the public address of its NAT, so both are dropped whatever the gatherer
// produced.
//
// This is the second of the two halves that keep the address off the wire: the
// gatherer is also restricted to relay candidates, and a test fails if either
// half stops holding.
func relayCandidateOnly(cand *webrtc.ICECandidate) bool {
	return cand != nil && cand.Typ == webrtc.ICECandidateTypeRelay
}

var (
	codecName    = regexp.MustCompile(`^[a-zA-Z0-9.-]{1,32}$`)
	feedbackName = regexp.MustCompile(`^[a-zA-Z0-9-]{1,32}$`)
)

func visibleToken(s string) bool {
	if len(s) > 256 {
		return false
	}
	for _, ch := range s {
		if ch < '!' || ch > '~' {
			return false
		}
	}
	return true
}

func validRemotePayloads(payloads []sigPayloadType) bool {
	if len(payloads) > 64 {
		return false
	}
	var seen [128]bool
	for _, p := range payloads {
		if p.ID < 0 || p.ID >= len(seen) || seen[p.ID] || !codecName.MatchString(p.Name) ||
			p.Clockrate < 1 || p.Clockrate > 384000 || p.Channels < 0 || p.Channels > 8 ||
			len(p.FeedbackTypes) > 16 || len(p.Parameters) > 32 {
			return false
		}
		seen[p.ID] = true
		for _, f := range p.FeedbackTypes {
			if !feedbackName.MatchString(f.Type) || (f.Subtype != "" && !feedbackName.MatchString(f.Subtype)) {
				return false
			}
		}
		for key, value := range p.Parameters {
			if !visibleToken(key) || !visibleToken(value) || strings.ContainsAny(key, ";=") ||
				strings.Contains(value, ";") || (key == "" && strings.Contains(value, "=")) {
				return false
			}
		}
	}
	// An RTX payload may refer to a codec later in the same media section.
	for _, p := range payloads {
		if apt, ok := p.Parameters["apt"]; ok {
			target, err := strconv.ParseUint(apt, 10, 7)
			if err != nil || int(target) == p.ID || !seen[target] {
				return false
			}
		}
	}
	return true
}

func validStreamID(s string) bool {
	return len(s) > 0 && len(s) <= 10 && s[0] != '0' && parseSSRC(s) != 0
}

// A bad later section must not commit earlier SSRCs or consume the sole
// negotiation slot. Check the entire offer or answer first.
func validRemoteChannels(msg *negotiateChannelsMessage) bool {
	if !validStreamID(msg.ExchangeID) || len(msg.Contents) == 0 || len(msg.Contents) > 16 {
		return false
	}
	streams := make(map[string]bool)
	for _, c := range msg.Contents {
		if (c.Type != "audio" && c.Type != "video") || !validStreamID(c.Ssrc) || streams[c.Ssrc] ||
			len(c.RtpExtensions) > 32 || len(c.SsrcGroups) > 8 || !validRemotePayloads(c.PayloadTypes) {
			return false
		}
		streams[c.Ssrc] = true
		var extensions [256]bool
		for _, ext := range c.RtpExtensions {
			if ext.ID < 1 || ext.ID >= len(extensions) || extensions[ext.ID] || ext.URI == "" || !visibleToken(ext.URI) {
				return false
			}
			extensions[ext.ID] = true
		}
		for _, g := range c.SsrcGroups {
			if len(g.Ssrcs) < 2 || len(g.Ssrcs) > 4 || (g.Semantics != "FID" && g.Semantics != "SIM" && g.Semantics != "FEC-FR") {
				return false
			}
			for _, id := range g.Ssrcs {
				if !validStreamID(id) {
					return false
				}
			}
		}
	}
	return true
}

func iceToken(token string, minLength, maxLength int) bool {
	if len(token) < minLength || len(token) > maxLength {
		return false
	}
	for _, c := range token {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '+' || c == '/') {
			return false
		}
	}
	return true
}

// Validate all advertised fingerprints before advancing the single ICE
// generation. Pion still authenticates the certificate during DTLS.
func validRemoteSetup(msg *initialSetupMessage) bool {
	if !iceToken(msg.Ufrag, 4, 256) || !iceToken(msg.Pwd, 22, 256) ||
		len(msg.Fingerprints) == 0 || len(msg.Fingerprints) > 4 {
		return false
	}
	for _, fp := range msg.Fingerprints {
		switch fp.Setup {
		case "active", "passive", "actpass":
		default:
			return false
		}
		size := map[string]int{"sha-256": 32, "sha-384": 48, "sha-512": 64}[strings.ToLower(fp.Hash)]
		if size == 0 || len(fp.Fingerprint) != 3*size-1 {
			return false
		}
		for i := 0; i < len(fp.Fingerprint); i += 3 {
			if i > 0 && fp.Fingerprint[i-1] != ':' {
				return false
			}
			var octet [1]byte
			if _, err := hex.Decode(octet[:], []byte(fp.Fingerprint[i:i+2])); err != nil {
				return false
			}
		}
	}
	return true
}

// A peer's type claim alone can't prove the route. Local TURN-only
// gathering remains mandatory even when the remote claims a relay.
func remoteRelay(line string) *webrtc.ICECandidate {
	line = strings.TrimPrefix(line, "a=")
	if len(line) > 512 || !strings.HasPrefix(line, "candidate:") {
		return nil
	}
	// Require unambiguous ASCII tokens before passing anything to ICE.
	fields := strings.Split(line, " ")
	if len(fields) < 8 || len(fields) > 8+2*16 || len(fields)%2 != 0 ||
		fields[1] != "1" || !strings.EqualFold(fields[2], "udp") ||
		fields[6] != "typ" || fields[7] != "relay" {
		return nil
	}
	for _, token := range fields {
		if token == "" {
			return nil
		}
		for i := range len(token) {
			if token[i] < '!' || token[i] > '~' {
				return nil
			}
		}
	}
	foundation := strings.TrimPrefix(fields[0], "candidate:")
	if !iceToken(foundation, 1, 32) {
		return nil
	}
	priority, err := strconv.ParseUint(fields[3], 10, 32)
	if err != nil || fields[3][0] == '0' || len(fields[5]) > 5 {
		return nil
	}
	addr, err := netip.ParseAddr(fields[4])
	if err != nil || addr.Zone() != "" {
		return nil
	}
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() && !addr.IsLoopback() {
		return nil
	}
	port, err := strconv.ParseUint(fields[5], 10, 16)
	if err != nil || port == 0 {
		return nil
	}
	cand, err := parseCandidate(line)
	if err != nil || !relayCandidateOnly(cand) || cand.Component != 1 ||
		cand.Protocol != webrtc.ICEProtocolUDP || cand.Port != uint16(port) ||
		cand.Priority != uint32(priority) || cand.Foundation != foundation ||
		!net.ParseIP(cand.Address).Equal(net.IP(addr.AsSlice())) {
		return nil
	}
	cand.Address = addr.String()
	// Diagnostic metadata is never needed to route a connectivity check.
	cand.RelatedAddress, cand.RelatedPort = "", 0
	return cand
}
