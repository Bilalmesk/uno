package calls

import (
	"net"
	"strconv"
	"strings"

	"github.com/go-faster/errors"
	"github.com/pion/webrtc/v4"

	"github.com/gotd/td/tg"
)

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
func relayServers(conns []tg.PhoneConnectionClass) []webrtc.ICEServer {
	var servers []webrtc.ICEServer
	for _, conn := range conns {
		w, ok := conn.(*tg.PhoneConnectionWebrtc)
		if !ok || !w.Turn || w.Port <= 0 {
			continue
		}
		var hosts []string
		if w.IP != "" {
			hosts = append(hosts, w.IP)
		}
		if w.Ipv6 != "" {
			hosts = append(hosts, "["+w.Ipv6+"]")
		}
		for _, host := range hosts {
			addr := net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(w.Port))
			servers = append(servers, webrtc.ICEServer{
				URLs:       []string{"turn:" + addr + "?transport=udp"},
				Username:   w.Username,
				Credential: w.Password,
			})
		}
	}
	return servers
}

// reflectorEndpoints counts the entries served by Telegram's reflector protocol.
// "Telegram offered only reflector endpoints" and "Telegram offered no relay at
// all" are different answers, and only the first one has a known fix, so the
// refusal keeps them apart.
func reflectorEndpoints(conns []tg.PhoneConnectionClass) int {
	n := 0
	for _, conn := range conns {
		if _, ok := conn.(*tg.PhoneConnection); ok {
			n++
		}
	}
	return n
}

// noRelayError explains a refusal without changing what it is: errors.Is still
// answers ErrNoRelay.
func noRelayError(conns []tg.PhoneConnectionClass) error {
	if n := reflectorEndpoints(conns); n > 0 {
		return errors.Wrapf(ErrNoRelay,
			"Telegram offered %d reflector endpoint(s) and no turn endpoint", n)
	}
	return errors.Wrapf(ErrNoRelay, "Telegram offered no turn endpoint")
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
