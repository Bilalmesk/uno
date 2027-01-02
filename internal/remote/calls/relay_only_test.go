package calls

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	pion "github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"

	"github.com/gotd/td/tg"
)

func TestOversizedSignalNeverReachesDecoder(t *testing.T) {
	for _, outgoing := range []bool{true, false} {
		key := testKey(t)
		sender := newSignalingEncryption(key, !outgoing)
		receiver := newSignalingEncryption(key, outgoing)
		packet, err := sender.encryptMessage(make([]byte, 1<<20))
		if err != nil {
			t.Fatal(err)
		}
		client := &Client{call: &call{input: tg.InputPhoneCall{ID: 9}, sig: receiver, conn: &Conn{}}}
		if err := client.HandleSignalingData(t.Context(), &tg.UpdatePhoneCallSignalingData{PhoneCallID: 9, Data: packet}); err != nil {
			t.Fatal(err)
		}
		if len(receiver.seen) != 0 || len(receiver.toAck) != 0 {
			t.Fatal("oversized wire packet affected signaling state")
		}
	}
}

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

func TestRelayOnlyRejectsMalformedTURNBeforeICE(t *testing.T) {
	for _, tc := range []struct {
		ip, ipv6 string
		port     int
	}{
		{"relay.invalid", "", 3478},
		{"192.0.2.1?transport=tcp", "", 3478},
		{"", "fe80::1%eth0", 3478},
		{"0.0.0.0", "::", 3478},
		{"224.0.0.1", "ff02::1", 3478},
		{"192.0.2.1", "", 65536},
		{"192.0.2.1", "", -1},
	} {
		conns := []tg.PhoneConnectionClass{
			&tg.PhoneConnectionWebrtc{Turn: true, IP: tc.ip, Ipv6: tc.ipv6, Port: tc.port, Username: "u", Password: "p"},
			&tg.PhoneConnectionWebrtc{Stun: true, IP: "192.0.2.2", Port: 3478},
		}
		if usableTurn(conns) != 0 || len(relayServers(conns)) != 0 {
			t.Errorf("invalid TURN endpoint admitted: %+v", tc)
			continue
		}
		for _, outgoing := range []bool{true, false} {
			conn := NewClient(nil, Options{}).newCallConn(outgoing)
			err := conn.open(conns)
			var refusal *NoRelayError
			if !errors.As(err, &refusal) || refusal.Turn != 1 || refusal.Usable != 0 {
				t.Fatalf("expected one offered and zero configurable entries, got %v", err)
			}
			if !errors.Is(err, ErrNoRelay) || conn.gatherer != nil {
				t.Fatalf("endpoint %+v, outgoing=%v: want refusal before gathering, got %v", tc, outgoing, err)
			}
		}
	}
}

func TestRelayOnlyKeepsValidAddressOfMixedOffer(t *testing.T) {
	conns := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{
			Turn: true, IP: "relay.invalid", Ipv6: "2001:db8::7", Port: 65535, Username: "u", Password: "p",
		},
	}
	servers := relayServers(conns)
	if usableTurn(conns) != 1 || len(servers) != 1 || len(servers[0].URLs) != 1 ||
		servers[0].URLs[0] != "turn:[2001:db8::7]:65535?transport=udp" {
		t.Fatal("expected only the valid IPv6 TURN URL")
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
	if !errors.As(withReflector, &nre) || nre.Reflectors != 1 || nre.Turn != 0 || nre.Usable != 0 {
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

func TestInitialMediaStateMatchesCallMode(t *testing.T) {
	for _, tc := range []struct {
		outgoing, video bool
		want            string
	}{
		{true, false, "inactive"},
		{true, true, "active"},
		{false, true, "inactive"},
	} {
		conn := NewClient(nil, Options{Video: tc.video}).newCallConn(tc.outgoing)
		var messages [][]byte
		conn.emit = func(data []byte) { messages = append(messages, data) }
		conn.sendMediaState()
		var state mediaStateMessage
		if len(messages) != 1 || jsonUnmarshal(messages[0], &state) != nil ||
			state.Type != typeMediaState || state.VideoState != tc.want || state.ScreencastState != "inactive" {
			t.Fatalf("wrong initial media state for %+v: %+v", tc, state)
		}
	}
}

func TestChannelAdmissionIsAtomic(t *testing.T) {
	c := NewClient(nil, Options{}).newCallConn(false)
	c.neg = newContentNegotiation()
	c.audioSSRC, c.videoSSRC = 20, 21
	replies := 0
	c.emit = func([]byte) { replies++ }
	makeOffer := func() negotiateChannelsMessage {
		return negotiateChannelsMessage{Type: typeNegotiateChannels, ExchangeID: "4294967295", Contents: []mediaContent{audioContent(10), videoContent(11)}}
	}
	for name, change := range map[string]func(*negotiateChannelsMessage){
		"zero":     func(m *negotiateChannelsMessage) { m.ExchangeID = "0" },
		"overflow": func(m *negotiateChannelsMessage) { m.ExchangeID = "4294967296" },
		"empty":    func(m *negotiateChannelsMessage) { m.Contents = nil },
		"count": func(m *negotiateChannelsMessage) {
			for i := range 15 {
				m.Contents = append(m.Contents, videoContent(uint32(100+i)))
			}
		},
		"duplicate":     func(m *negotiateChannelsMessage) { m.Contents[1].Ssrc = "10" },
		"bad group":     func(m *negotiateChannelsMessage) { m.Contents[1].SsrcGroups[0].Ssrcs[1] = "01" },
		"bad transport": func(m *negotiateChannelsMessage) { m.Contents[1].Type = "data" },
		"extension":     func(m *negotiateChannelsMessage) { m.Contents[1].RtpExtensions[0].ID = 3 },
		"line break":    func(m *negotiateChannelsMessage) { m.Contents[1].RtpExtensions[0].URI = "urn:x\r\n" },
		"duplicate codec": func(m *negotiateChannelsMessage) {
			m.Contents[1].PayloadTypes = append(m.Contents[1].PayloadTypes, videoContent(11).PayloadTypes[0])
		},
		"rate":         func(m *negotiateChannelsMessage) { m.Contents[1].PayloadTypes[0].Clockrate = 384001 },
		"parameter":    func(m *negotiateChannelsMessage) { m.Contents[0].PayloadTypes[0].Parameters["a"] = "b;c" },
		"feedback":     func(m *negotiateChannelsMessage) { m.Contents[0].PayloadTypes[0].FeedbackTypes[0].Type = "a b" },
		"self":         func(m *negotiateChannelsMessage) { m.Contents[0].PayloadTypes[0].Parameters["apt"] = "111" },
		"other stream": func(m *negotiateChannelsMessage) { m.Contents[0].PayloadTypes[0].Parameters["apt"] = "100" },
	} {
		msg := makeOffer()
		change(&msg)
		data, err := jsonMarshal(msg)
		if err != nil {
			t.Fatal(err)
		}
		if c.onSignal(data) == nil || c.negotiated || replies != 0 || c.neg.peerAudio != 0 || c.neg.peerVideo != 0 {
			t.Fatal(name)
		}
	}
	msg := makeOffer()
	rtx := sigPayloadType{ID: 127, Name: "rtx", Clockrate: 90000, Parameters: map[string]string{"apt": "100"}}
	msg.Contents[1].PayloadTypes = append([]sigPayloadType{rtx}, msg.Contents[1].PayloadTypes...)
	data, err := jsonMarshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := c.onSignal(data); err != nil {
			t.Fatal(err)
		}
	}
	if !c.negotiated || replies != 1 || c.neg.peerAudio != 10 || c.neg.peerVideo != 11 {
		t.Fatal("valid retransmitted offer was not applied once")
	}
}

func TestRemoteSetupAdmission(t *testing.T) {
	fp := sigFingerprint{Hash: "sha-256", Setup: "actpass", Fingerprint: strings.Repeat("Ab:", 31) + "00"}
	valid := initialSetupMessage{Type: typeInitialSetup, Ufrag: "a+/1", Pwd: strings.Repeat("j", 22), Fingerprints: []sigFingerprint{fp}}
	for hash, size := range map[string]int{"SHA-256": 32, "sha-384": 48, "sha-512": 64} {
		msg := valid
		msg.Ufrag, msg.Pwd = strings.Repeat("x", 256), strings.Repeat("y", 256)
		msg.Fingerprints = []sigFingerprint{fp, fp, fp, {Hash: hash, Setup: "passive", Fingerprint: strings.Repeat("A0:", size-1) + "88"}}
		if !validRemoteSetup(&msg) || !validRemoteSetup(&valid) {
			t.Fatal("valid remote setup rejected", hash)
		}
	}
	for i, change := range []func(*initialSetupMessage){
		func(m *initialSetupMessage) { m.Ufrag = "abc" },
		func(m *initialSetupMessage) { m.Ufrag = "bad\n" },
		func(m *initialSetupMessage) { m.Pwd = strings.Repeat("a", 21) },
		func(m *initialSetupMessage) { m.Pwd = strings.Repeat("a", 257) },
		func(m *initialSetupMessage) { m.Fingerprints = nil },
		func(m *initialSetupMessage) { m.Fingerprints = []sigFingerprint{fp, fp, fp, fp, fp} },
		func(m *initialSetupMessage) { m.Fingerprints = append(m.Fingerprints, sigFingerprint{}) },
		func(m *initialSetupMessage) { m.Fingerprints[0].Setup = "holdconn" },
		func(m *initialSetupMessage) { m.Fingerprints[0].Hash = "sha-1" },
		func(m *initialSetupMessage) { m.Fingerprints[0].Fingerprint = fp.Fingerprint[3:] },
		func(m *initialSetupMessage) { m.Fingerprints[0].Fingerprint = "GG" + fp.Fingerprint[2:] },
		func(m *initialSetupMessage) {
			m.Fingerprints[0].Fingerprint = strings.Replace(fp.Fingerprint, ":", "-", 1)
		},
	} {
		msg := valid
		msg.Fingerprints = []sigFingerprint{fp}
		change(&msg)
		data, err := jsonMarshal(msg)
		if err != nil {
			t.Fatal(err)
		}
		for _, outgoing := range []bool{true, false} {
			c := NewClient(nil, Options{}).newCallConn(outgoing)
			c.pendingRemote = []*webrtc.ICECandidate{{}}
			if c.onSignal(data) == nil || c.remoteReady || len(c.pendingRemote) != 1 {
				t.Fatalf("invalid setup %d advanced transport", i)
			}
		}
	}
}

func TestRemoteRelayGrammar(t *testing.T) {
	const base = "candidate:1 1 udp 123 192.0.2.1 4000 typ relay"
	exact := base + " x " + strings.Repeat("z", 512-len(base)-3)
	for _, line := range []string{base, "a=" + base, exact, base + strings.Repeat(" x y", 16),
		strings.Replace(base, ":1 ", ":"+strings.Repeat("f", 32)+" ", 1)} {
		if remoteRelay(line) == nil {
			t.Errorf("rejected valid candidate %q", line)
		}
	}
	for _, line := range []string{exact + "x", base + strings.Repeat(" x y", 17), base + " x",
		base + " x y\t", base + " x \u00a0", base + "  x y", strings.TrimPrefix(base, "candidate:"),
		strings.Replace(base, ":1 ", ":"+strings.Repeat("f", 33)+" ", 1),
		strings.Replace(base, ":1 ", ":! ", 1), strings.Replace(base, ":1 ", ": ", 1),
		strings.Replace(base, " 1 ", " 01 ", 1), strings.Replace(base, "udp", "tcp", 1),
		strings.Replace(base, "123", "0", 1), strings.Replace(base, "123", "0123", 1),
		strings.Replace(base, "123", "4294967296", 1), strings.Replace(base, "4000", "004000", 1)} {
		if remoteRelay(line) != nil {
			t.Errorf("accepted invalid candidate %q", line)
		}
	}
}

func TestRemoteRelayAdmissionBeforeAndAfterSetup(t *testing.T) {
	const valid = "candidate:1 1 udp 123 192.0.2.1 4000 typ relay raddr 10.1.1.1 rport 5555"
	invalid := []string{
		"candidate:1 1 udp 123 192.0.2.1 4000 typ host",
		"candidate:1 1 udp 123 192.0.2.1 4000 typ srflx",
		"candidate:1 1 udp 123 192.0.2.1 4000 typ prflx",
		"candidate:1 1 udp 123 example.invalid 4000 typ relay",
		"candidate:1 1 udp 123 192.0.2.1 65537 typ relay",
		"candidate:1 1 udp 123 192.0.2.1 0 typ relay",
		"candidate:1 1 udp 123 0.0.0.0 4000 typ relay",
		"candidate:1 1 udp 123 :: 4000 typ relay",
		valid + "\r\na=candidate:1 1 udp 123 10.1.1.1 5555 typ host",
		valid + strings.Repeat(" ", 2048),
	}
	for _, outgoing := range []bool{false, true} {
		c := NewClient(nil, Options{}).newCallConn(outgoing)
		send := func(line string) {
			t.Helper()
			data, err := jsonMarshal(candidatesMessage{Type: typeCandidates, Candidates: []candidateDescription{{SdpString: line}}})
			if err != nil || c.onSignal(data) != nil {
				t.Fatal("candidate signaling failed")
			}
		}
		for _, line := range invalid {
			send(line)
		}
		if len(c.pendingRemote) != 0 || len(c.remoteRelays) != 0 {
			t.Fatal("non-relay or malformed endpoint reached queue")
		}
		send(valid)
		send("a=" + valid)
		send("candidate:1 1 udp 123 2001:db8::1 4000 typ relay")
		if len(c.pendingRemote) != 2 || len(c.remoteRelays) != 2 {
			t.Fatal("wrong deduplicated relay count")
		}
		for _, candidate := range c.pendingRemote {
			if !relayCandidateOnly(candidate) || candidate.RelatedAddress != "" || candidate.RelatedPort != 0 {
				t.Fatal("queued related endpoint")
			}
		}
		if c.handleCandidates(make([]byte, 65537)) == nil {
			t.Fatal("accepted oversized batch")
		}
		// No ICE agent is installed. A direct candidate handed to the transport
		// after setup would fail this test immediately.
		c.remoteReady = true
		for _, line := range invalid {
			send(line)
		}
		send(valid)
		if len(c.remoteRelays) != 2 {
			t.Fatal("setup reset the admission filter")
		}
	}
}

func TestRemoteRelayQueueBoundAcrossMessages(t *testing.T) {
	c := NewClient(nil, Options{}).newCallConn(true)
	for i := 0; i < maxRemoteRelays+10; i++ {
		line := "candidate:1 1 udp 123 192.0.2.1 " + strconv.Itoa(4000+i) + " typ relay"
		data, err := jsonMarshal(candidatesMessage{Type: typeCandidates, Candidates: []candidateDescription{{SdpString: line}}})
		if err != nil || c.handleCandidates(data) != nil {
			t.Fatal("candidate signaling failed")
		}
	}
	if len(c.pendingRemote) != maxRemoteRelays || len(c.remoteRelays) != maxRemoteRelays {
		t.Fatal("relay queue bound not enforced")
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

// Inspect the actual signaling payload through the pinned Pion candidate parser.
func TestRelayRelatedAddressPrivacy(t *testing.T) {
	for _, tc := range []struct {
		name, relay, related, hidden string
		port                         uint16
	}{
		{"IPv4", "192.0.2.33", "198.51.100.71", "0.0.0.0", 45678},
		{"IPv6", "2001:db8:1::33", "2001:db8:2::71", "::", 45678},
		{"IPv4 wildcard", "192.0.2.33", "0.0.0.0", "0.0.0.0", 45678},
		{"IPv6 wildcard", "2001:db8:1::33", "::", "::", 45678},
		{"missing related endpoint", "192.0.2.33", "", "0.0.0.0", 0},
		{"already private", "2001:db8:1::33", "::", "::", 9},
	} {
		t.Run(tc.name, func(t *testing.T) {
			conn := NewClient(nil, Options{}).newCallConn(true)
			var messages [][]byte
			conn.emit = func(payload []byte) { messages = append(messages, append([]byte(nil), payload...)) }
			candidate := &webrtc.ICECandidate{
				Foundation: "123", Component: 1, Priority: 1112345,
				Address: tc.relay, Port: 5000, Protocol: webrtc.ICEProtocolUDP,
				Typ: webrtc.ICECandidateTypeRelay, RelatedAddress: tc.related, RelatedPort: tc.port,
			}
			original := *candidate
			conn.sendCandidate(candidate)
			if len(messages) != 1 || conn.relayCandidates != 1 {
				t.Fatalf("emitted %d messages, counted %d candidates", len(messages), conn.relayCandidates)
			}
			var msg candidatesMessage
			if err := jsonUnmarshal(messages[0], &msg); err != nil || msg.Type != typeCandidates || len(msg.Candidates) != 1 {
				t.Fatalf("invalid candidates message: %s (%v)", messages[0], err)
			}
			line := msg.Candidates[0].SdpString
			if remoteRelay(line) == nil {
				t.Fatal("emitted relay cannot be received")
			}
			parsed, err := pion.UnmarshalCandidate(line)
			if err != nil {
				t.Fatalf("parse emitted candidate %q: %v", line, err)
			}
			if parsed.Address() != tc.relay || parsed.Port() != 5000 || parsed.Type() != pion.CandidateTypeRelay ||
				parsed.Foundation() != "123" || parsed.Component() != 1 || parsed.Priority() != 1112345 ||
				parsed.NetworkType().NetworkShort() != "udp" {
				t.Fatalf("relay endpoint or ICE metadata changed: %q", line)
			}
			if *candidate != original {
				t.Fatal("local candidate was mutated")
			}
			related := parsed.RelatedAddress()
			if related == nil || related.Address != tc.hidden || related.Port != 9 {
				t.Fatalf("related endpoint exposed: wire=%q; want raddr %s rport 9", line, tc.hidden)
			}
		})
	}
}

func TestRelayInvalidAddressRefused(t *testing.T) {
	conn := NewClient(nil, Options{}).newCallConn(true)
	sent := 0
	conn.emit = func([]byte) { sent++ }
	conn.sendCandidate(&webrtc.ICECandidate{
		Foundation: "1", Component: 1, Priority: 1,
		Address: "invalid relay endpoint", Port: 5000, Protocol: webrtc.ICEProtocolUDP,
		Typ: webrtc.ICECandidateTypeRelay, RelatedAddress: "198.51.100.71", RelatedPort: 45678,
	})
	if sent != 0 || conn.relayCandidates != 0 {
		t.Fatal("invalid address reached signaling or counted as a usable relay")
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

// The counts a refusal shows are taken from the offer confirmed before
// gathering, so they have to outlive a gathering that finds nothing. This is the
// deterministic half of that property: no network and no timing, just the
// summary recorded at confirm time and the empty gather that follows it.
func TestRelayCountsSurviveEmptyGathering(t *testing.T) {
	conns := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 3478, Username: "u", Password: "p"},
		&tg.PhoneConnectionWebrtc{Stun: true, IP: "192.0.2.11", Port: 3478},
		&tg.PhoneConnection{IP: "192.0.2.12", Port: 443, PeerTag: []byte{1, 2, 3, 4}},
	}
	client := NewClient(nil, Options{})
	client.noteOffered(conns)
	conn := client.newCallConn(true)
	conn.gatheringComplete()
	if !conn.RelayUnavailable() {
		t.Fatal("empty gathering did not report a missing relay")
	}
	if offered, usable, reflectors := client.RelayCounts(); offered != 1 || usable != 1 || reflectors != 1 {
		t.Fatalf("counts after empty gathering = %d offered, %d usable, %d reflectors", offered, usable, reflectors)
	}
	// The refusal carries the same numbers, so the window, the log line and the
	// summary cannot disagree about what Telegram offered.
	var refusal *NoRelayError
	if err := noRelayError(conns); !errors.As(err, &refusal) ||
		refusal.Turn != 1 || refusal.Usable != 1 || refusal.Reflectors != 1 {
		t.Fatalf("refusal counts disagree with the offer: %v", err)
	}
}

// The refusal states both numbers, because the sentence it used to print was true
// and unhelpful: it could not tell "Telegram sent nothing" from "Telegram sent
// something this client cannot use".
//
// The counting unit is entries, in both numbers. A turn entry with no port was
// still issued, so it is offered and not usable; one entry carrying both an IPv4
// and an IPv6 address is one entry, offered once and usable once, even though
// relayServers builds a URL for each address. The last case below pins that
// difference rather than leaving it to the comment.
func TestNoRelayErrorSaysWhatWasOfferedAndWhatWasUsable(t *testing.T) {
	for _, tc := range []struct {
		name                   string
		conns                  []tg.PhoneConnectionClass
		offered, usable, refls int
	}{
		{
			name: "offered but unusable",
			conns: []tg.PhoneConnectionClass{
				&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 65536, Username: "u", Password: "p"},
				&tg.PhoneConnection{IP: "192.0.2.11", Port: 443, PeerTag: []byte{1}},
			},
			offered: 1, usable: 0, refls: 1,
		},
		{
			name: "offered with no port",
			conns: []tg.PhoneConnectionClass{
				&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 0, Username: "u", Password: "p"},
			},
			offered: 1, usable: 0,
		},
		{
			// No credentials: usableRelay refuses it, but Telegram still sent it,
			// so it is offered and not usable. The summary tests cover this entry
			// elsewhere; the refusal's own table has to say it too, or the table
			// is only as complete as the last reviewer's memory.
			name: "offered with no credentials",
			conns: []tg.PhoneConnectionClass{
				&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 3478},
			},
			offered: 1, usable: 0,
		},
		{
			// A usable entry must not be lost beside an unusable one, and the
			// sentence has to show both arrived.
			name: "one usable and one unusable together",
			conns: []tg.PhoneConnectionClass{
				&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 3478, Username: "u", Password: "p"},
				&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.11", Port: 65536, Username: "u", Password: "p"},
			},
			offered: 2, usable: 1,
		},
		{
			name: "one entry with two addresses",
			conns: []tg.PhoneConnectionClass{
				&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Ipv6: "2001:db8::10", Port: 3478, Username: "u", Password: "p"},
			},
			offered: 1, usable: 1,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := noRelayError(tc.conns)
			var nre *NoRelayError
			if !errors.As(err, &nre) {
				t.Fatalf("noRelayError = %v; want a NoRelayError", err)
			}
			if nre.Turn != tc.offered || nre.Usable != tc.usable || nre.Reflectors != tc.refls {
				t.Fatalf("refusal counts = %d offered, %d usable, %d reflector; want %d, %d and %d",
					nre.Turn, nre.Usable, nre.Reflectors, tc.offered, tc.usable, tc.refls)
			}
			want := fmt.Sprintf("no usable relay endpoint: Telegram offered %s, %d of which this client can configure, and %s.",
				entryWord(tc.offered, "turn"), tc.usable, entryWord(tc.refls, "reflector"))
			if got := nre.Error(); got != want {
				t.Fatalf("the refusal reads %q; want %q", got, want)
			}
		})
	}
}

// One entry, two addresses, two URLs. The sentence counts entries, so the URL
// count is a separate fact and has to be asserted separately, or a later change
// could conflate the two and still pass the count tests.
func TestOneRelayEntryWithTwoAddressesIsOneEndpointAndTwoURLs(t *testing.T) {
	conns := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Ipv6: "2001:db8::10", Port: 3478, Username: "u", Password: "p"},
	}
	if offered, _ := relayEndpoints(conns); offered != 1 {
		t.Fatalf("offered = %d; want 1 entry", offered)
	}
	if usable := usableTurn(conns); usable != 1 {
		t.Fatalf("usable = %d; want 1 entry", usable)
	}
	if servers := relayServers(conns); len(servers) != 2 {
		t.Fatalf("relayServers built %d URLs from a dual-address entry; want 2", len(servers))
	}
}

// The sentence counts entries, and says so. Written here rather than reusing
// entryCount, so a change to the wording has to change this expectation too
// instead of silently agreeing with itself.
func entryWord(n int, kind string) string {
	if n == 1 {
		return "1 " + kind + " entry"
	}
	return strconv.Itoa(n) + " " + kind + " entries"
}
