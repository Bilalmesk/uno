package calls

import (
	"errors"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"

	"github.com/gotd/td/tg"
)

// The refusal is the whole point: with no turn endpoint there is no path that
// keeps the local address private, so the call must not reach ICE at all.
func TestRelayOnlyRefusesWithoutTurnEndpoint(t *testing.T) {
	for _, tc := range []struct {
		name  string
		conns []tg.PhoneConnectionClass
	}{
		{name: "empty"},
		{name: "stun only", conns: []tg.PhoneConnectionClass{
			&tg.PhoneConnectionWebrtc{Stun: true, IP: "192.0.2.10", Port: 3478},
		}},
		{name: "reflector only", conns: []tg.PhoneConnectionClass{
			&tg.PhoneConnection{IP: "192.0.2.10", Port: 443, PeerTag: []byte{1, 2, 3, 4}},
		}},
		{name: "turn without credentials", conns: []tg.PhoneConnectionClass{
			&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 3478},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := NewClient(nil, Options{}).newCallConn(true)
			err := conn.open(tc.conns)
			if !errors.Is(err, ErrNoRelay) {
				t.Fatalf("open = %v; want ErrNoRelay", err)
			}
			if conn.gatherer != nil {
				t.Fatal("a refused call still built an ICE gatherer")
			}
		})
	}
}

// The refusal names which case it is, without changing what it is.
func TestNoRelayErrorNamesReflectorEndpoints(t *testing.T) {
	withReflector := noRelayError([]tg.PhoneConnectionClass{
		&tg.PhoneConnection{IP: "192.0.2.10", Port: 443, PeerTag: []byte{1}},
	})
	if !errors.Is(withReflector, ErrNoRelay) {
		t.Fatalf("reflector refusal = %v", withReflector)
	}
	bare := noRelayError(nil)
	if !errors.Is(bare, ErrNoRelay) || withReflector.Error() == bare.Error() {
		t.Fatalf("refusals do not differ: %q vs %q", withReflector, bare)
	}
	// The counts are what makes the first real call decisive, so they must
	// survive as data, not only as prose.
	var nre *NoRelayError
	if !errors.As(withReflector, &nre) || nre.Reflectors != 1 || nre.Turn != 0 {
		t.Fatalf("refusal counts = %#v", nre)
	}
	turn, reflectors := relayEndpoints([]tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 3478},
		&tg.PhoneConnectionWebrtc{Stun: true, IP: "192.0.2.11", Port: 3478},
		&tg.PhoneConnection{IP: "192.0.2.12", Port: 443, PeerTag: []byte{1}},
	})
	if turn != 1 || reflectors != 1 {
		t.Fatalf("endpoint counts = %d turn, %d reflector", turn, reflectors)
	}
}

// Gathering is pinned to relay candidates: no host candidate and no
// server-reflexive one can be produced, whatever Telegram issued.
func TestRelayOnlyGatherOptionsAreRelay(t *testing.T) {
	conn := NewClient(nil, Options{}).newCallConn(true)
	servers := relayServers([]tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{
			Turn: true, IP: "192.0.2.10", Port: 3478, Username: "u", Password: "p",
		},
	})
	opts := conn.iceGatherOptions(servers)
	if opts.ICEGatherPolicy != webrtc.ICETransportPolicyRelay {
		t.Fatalf("gather policy = %v; want relay", opts.ICEGatherPolicy)
	}
	if len(opts.ICEServers) != 1 {
		t.Fatalf("ice servers = %#v; want the turn entry", opts.ICEServers)
	}
}

// The second half of the guarantee: even if the gatherer produced a host or
// server-reflexive candidate, it never reaches the offer.
func TestDirectCandidatesNeverReachTheOffer(t *testing.T) {
	for _, tc := range []struct {
		name    string
		typ     webrtc.ICECandidateType
		address string
		emitted bool
	}{
		{name: "host", typ: webrtc.ICECandidateTypeHost, address: "192.168.1.5"},
		{name: "srflx", typ: webrtc.ICECandidateTypeSrflx, address: "203.0.113.7"},
		{name: "prflx", typ: webrtc.ICECandidateTypePrflx, address: "203.0.113.7"},
		{name: "relay", typ: webrtc.ICECandidateTypeRelay, address: "149.154.167.1", emitted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := NewClient(nil, Options{}).newCallConn(true)
			var sent []byte
			conn.emit = func(payload []byte) { sent = append(sent, payload...) }
			conn.sendCandidate(&webrtc.ICECandidate{
				Foundation: "1", Component: 1, Priority: 1,
				Address: tc.address, Port: 5000, Protocol: webrtc.ICEProtocolUDP,
				Typ: tc.typ,
			})
			if tc.emitted != (len(sent) > 0) {
				t.Fatalf("emitted=%v want %v (payload %q)", len(sent) > 0, tc.emitted, sent)
			}
			if !tc.emitted && conn.relayCandidates != 0 {
				t.Fatalf("a dropped candidate was counted as relay: %d", conn.relayCandidates)
			}
		})
	}
}

// A call that gathers no relay candidate has no path. It says so through
// Gathered and RelayUnavailable instead of waiting for a connection.
func TestRelayUnavailableAfterEmptyGathering(t *testing.T) {
	conn := NewClient(nil, Options{}).newCallConn(true)
	notified := make(chan struct{}, 1)
	conn.OnRelayUnavailable(func() {
		select {
		case notified <- struct{}{}:
		default:
		}
	})
	conn.gatheringComplete()
	select {
	case <-conn.Gathered():
	case <-time.After(time.Second):
		t.Fatal("gathering completion was not reported")
	}
	if !conn.RelayUnavailable() {
		t.Fatal("empty gathering did not report a missing relay")
	}
	select {
	case <-notified:
	case <-time.After(time.Second):
		t.Fatal("no-relay callback was not delivered")
	}

	// A gathering that produced a relay candidate is a usable path.
	ok := NewClient(nil, Options{}).newCallConn(true)
	ok.relayCandidates = 1
	ok.gatheringComplete()
	if ok.RelayUnavailable() {
		t.Fatal("a relay candidate was reported as unavailable")
	}
}
