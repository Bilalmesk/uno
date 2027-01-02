package calls

import (
	"context"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/tg"
	"github.com/pion/rtp"
	"github.com/pion/turn/v5"
	"github.com/pion/webrtc/v4"
)

const (
	turnRealm  = "uno.test"
	turnSecret = "uno-relay-fixture-secret"
)

// startTURNServer runs a real TURN server on loopback, so a test can prove the
// relayed path connects instead of only proving that unusable paths are
// refused. The address it returns is the one Telegram would have issued.
func startTURNServer(t *testing.T) (*turn.Server, string, string, string) {
	t.Helper()
	server, address, user, password, _ := startObservedTURNServer(t)
	return server, address, user, password
}

func startObservedTURNServer(t *testing.T) (*turn.Server, string, string, string, *atomic.Int64) {
	t.Helper()
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen for turn: %v", err)
	}
	t.Cleanup(func() { _ = pc.Close() }) // register immediately, even if TURN setup fails
	auth := turn.NewLongTermAuthHandler(turnSecret, nil)
	attempts := &atomic.Int64{}
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: turnRealm,
		AuthHandler: func(request *turn.RequestAttributes) (string, []byte, bool) {
			attempts.Add(1)
			return auth(request)
		},
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn:        pc,
			PermissionHandler: func(_ net.Addr, target net.IP) bool { return target.IsLoopback() },
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{
				RelayAddress: net.ParseIP("127.0.0.1"),
				Address:      "127.0.0.1",
			},
		}},
	})
	if err != nil {
		t.Fatalf("start turn: %v", err)
	}
	t.Cleanup(func() { _ = server.Close() })
	user, password, err := turn.GenerateLongTermCredentials(turnSecret, time.Hour)
	if err != nil {
		t.Fatalf("turn credentials: %v", err)
	}
	return server, pc.LocalAddr().String(), user, password, attempts
}

// turnEndpoints is the shape Telegram issues for a call that may be relayed: a
// phoneConnectionWebrtc entry flagged turn, with a username and a password.
func turnEndpoints(t *testing.T, address, user, password string) []tg.PhoneConnectionClass {
	t.Helper()
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		t.Fatalf("turn address %q: %v", address, err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatalf("turn port %q: %v", portText, err)
	}
	return []tg.PhoneConnectionClass{&tg.PhoneConnectionWebrtc{
		Turn: true, IP: host, Port: port, Username: user, Password: password,
	}}
}

// candidateLog records the ICE candidates one side sent to the other.
type candidateLog struct {
	mu    sync.Mutex
	lines []string
}

func (l *candidateLog) record(payload []byte) {
	var msg candidatesMessage
	if err := jsonUnmarshal(payload, &msg); err != nil || msg.Type != typeCandidates {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, cand := range msg.Candidates {
		l.lines = append(l.lines, cand.SdpString)
	}
}

func (l *candidateLog) snapshot() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

// connectPair wires a caller and a callee to each other the way startCall wires
// them to Telegram signaling, and returns once both report connected.
func connectPair(t *testing.T, endpoints []tg.PhoneConnectionClass) (*Conn, *Conn, *candidateLog, *candidateLog) {
	t.Helper()
	client := NewClient(nil, Options{})
	caller := client.newCallConn(true)
	callee := client.newCallConn(false)

	callerSent, calleeSent := &candidateLog{}, &candidateLog{}
	caller.emit = func(payload []byte) {
		callerSent.record(payload)
		if err := callee.onSignal(payload); err != nil {
			t.Logf("callee signal: %v", err)
		}
	}
	callee.emit = func(payload []byte) {
		calleeSent.record(payload)
		if err := caller.onSignal(payload); err != nil {
			t.Logf("caller signal: %v", err)
		}
	}

	if err := caller.open(endpoints); err != nil {
		t.Fatalf("caller open: %v", err)
	}
	if err := callee.open(endpoints); err != nil {
		t.Fatalf("callee open: %v", err)
	}

	connected := make(chan string, 2)
	caller.OnConnected(func() { connected <- "caller" })
	callee.OnConnected(func() { connected <- "callee" })
	if err := caller.start(); err != nil {
		t.Fatalf("caller start: %v", err)
	}

	seen := map[string]bool{}
	deadline := time.After(25 * time.Second)
	for len(seen) < 2 {
		select {
		case who := <-connected:
			seen[who] = true
		case <-deadline:
			t.Fatalf("relayed call did not connect; connected so far: %v", seen)
		}
	}
	return caller, callee, callerSent, calleeSent
}

// A relayed call has to connect. Every other test in this package proves a
// refusal or a negative; this one is the claim itself: two relay-only endpoints
// with nothing but a TURN server between them reach a connected media
// transport, and every candidate either side sent is a relay candidate.
func TestRelayOnlyCallCompletesThroughTURN(t *testing.T) {
	_, address, user, password := startTURNServer(t)
	endpoints := turnEndpoints(t, address, user, password)

	caller, callee, callerSent, calleeSent := connectPair(t, endpoints)
	defer func() {
		_ = caller.Close()
		_ = callee.Close()
	}()

	for side, log := range map[string]*candidateLog{"caller": callerSent, "callee": calleeSent} {
		lines := log.snapshot()
		if len(lines) == 0 {
			t.Fatalf("%s sent no candidate at all", side)
		}
		for _, line := range lines {
			if !strings.Contains(line, "typ relay") {
				t.Fatalf("%s sent a candidate that is not relayed: %q", side, line)
			}
		}
	}
}

// When the relay goes away, the call must not find a direct path to keep
// itself alive. This asserts the privacy half of that: after the TURN server is
// gone, neither side produces a non-relay candidate while the connection dies.
// Both ends must report disconnection within the consent timeout plus
// scheduling slack, even if neither participant explicitly hangs up.
func TestLosingTheRelayNeverProducesADirectCandidate(t *testing.T) {
	server, address, user, password := startTURNServer(t)
	endpoints := turnEndpoints(t, address, user, password)

	caller, callee, callerSent, calleeSent := connectPair(t, endpoints)
	defer func() {
		_ = caller.Close()
		_ = callee.Close()
	}()

	disconnected := make(chan string, 2)
	caller.OnDisconnected(func() { disconnected <- "caller" })
	callee.OnDisconnected(func() { disconnected <- "callee" })
	if err := server.Close(); err != nil {
		t.Fatalf("close turn: %v", err)
	}
	deadline := time.After(30 * time.Second)
	time.Sleep(3 * time.Second)
	seen := map[string]bool{}
waitForDisconnect:
	for len(seen) < 2 {
		select {
		case who := <-disconnected:
			seen[who] = true
		case <-deadline:
			t.Errorf("relay loss did not disconnect both ends, disconnected: %v", seen)
			break waitForDisconnect
		}
	}

	for side, log := range map[string]*candidateLog{"caller": callerSent, "callee": calleeSent} {
		for _, line := range log.snapshot() {
			if !strings.Contains(line, "typ relay") {
				t.Fatalf("%s fell back to a direct candidate after the relay went away: %q", side, line)
			}
		}
	}
}

// relayProofRPC is an in-memory stand-in for the Telegram RPC boundary, never a
// network client. Actual startCall encrypts each message and the other Client's
// real HandleSignalingData decrypts it. It does not simulate a media transport.
type relayProofRPC func(context.Context, bin.Encoder, bin.Decoder) error

func (f relayProofRPC) Invoke(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
	return f(ctx, in, out)
}

const relayProofID int64 = 271828

func relayProofClient(t *testing.T, ctx context.Context, queue chan<- *tg.UpdatePhoneCallSignalingData, outgoing bool) (*Client, *call) {
	t.Helper()
	api := tg.NewClient(relayProofRPC(func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
		switch req := in.(type) {
		case *tg.PhoneSendSignalingDataRequest:
			if req.Peer.ID != relayProofID || len(req.Data) < 16 {
				return fmt.Errorf("wrong proof call or missing encrypted frame")
			}
			update := &tg.UpdatePhoneCallSignalingData{PhoneCallID: req.Peer.ID, Data: append([]byte(nil), req.Data...)}
			select {
			case queue <- update:
			case <-ctx.Done():
				return ctx.Err()
			default:
				return fmt.Errorf("proof signaling queue full")
			}
			out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
			return nil
		case *tg.PhoneDiscardCallRequest:
			if req.Peer.ID != relayProofID {
				return fmt.Errorf("discard wrong proof call")
			}
			out.(*tg.UpdatesBox).Updates = &tg.UpdatesTooLong{}
			return nil
		default:
			return fmt.Errorf("unexpected proof RPC %T", in)
		}
	}))
	client := NewClient(api, Options{})
	state := newCallState(outgoing)
	client.setActive(state)
	client.setInput(state, tg.InputPhoneCall{ID: relayProofID, AccessHash: 1})
	t.Cleanup(func() {
		client.mu.Lock()
		active := client.call == state
		client.mu.Unlock()
		if active {
			client.clearActive(state)
		}
	})
	return client, state
}

func relayProofPacket(source int, kind webrtc.RTPCodecType, n uint16) *rtp.Packet {
	step := uint32(960)
	if kind == webrtc.RTPCodecTypeVideo {
		step = 3000
	}
	return &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: n, Timestamp: uint32(n) * step, Marker: true},
		Payload: []byte{0x55, byte(source), byte(kind), byte(n >> 8), byte(n)}}
}

type relayProofRTP struct {
	destination int
	kind        webrtc.RTPCodecType
	codec       string
	packet      *rtp.Packet
	err         error
}

// New real network proofs run only inside the product STUN script's
// disposable namespace. The ordinary package suite must not accidentally
// exercise a future leaking transport mutation on a host with default routes.
func observeIsolatedRelayDNS(t *testing.T, probe string) func(*testing.T) {
	t.Helper()
	if os.Getenv("UNO_ISOLATED_CALL_TEST") != "1" {
		t.Skip("requires disposable isolated network; run inside the product STUN proof sandbox")
	}
	// Never send even the .invalid positive control to a real DNS service if
	// the test marker was set without the accompanying resolver setup.
	if os.Getenv("GODEBUG") != "netdns=go" {
		t.Fatal("isolated proof must use the Go DNS resolver")
	}
	resolv, err := os.ReadFile("/etc/resolv.conf")
	if err != nil {
		t.Fatal(err)
	}
	nameservers := 0
	for _, line := range strings.Split(string(resolv), "\n") {
		fields := strings.Fields(strings.SplitN(line, "#", 2)[0])
		if len(fields) == 0 || fields[0] != "nameserver" {
			continue
		}
		if len(fields) != 2 || fields[1] != "127.0.0.1" {
			t.Fatal("non-fixture DNS resolver")
		}
		nameservers++
	}
	if nameservers != 1 {
		t.Fatal("expected exactly one fixture DNS resolver")
	}

	dns, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 53})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dns.Close() })
	count := func(t *testing.T) int {
		t.Helper()
		if err := dns.SetReadDeadline(time.Now().Add(200 * time.Millisecond)); err != nil {
			t.Fatal(err)
		}
		var n int
		buf := make([]byte, 2048)
		for {
			_, _, err := dns.ReadFromUDP(buf)
			if err != nil {
				if e, ok := err.(net.Error); !ok || !e.Timeout() {
					t.Fatal(err)
				}
				return n
			}
			n++
		}
	}
	// Exercise the same DefaultResolver the actual transport uses, and drain
	// its bounded lookup before recording any real test-path evidence.
	ctx, stop := context.WithTimeout(t.Context(), 3*time.Second)
	_, _ = net.DefaultResolver.LookupIPAddr(ctx, probe)
	stop()
	if n := count(t); n == 0 {
		t.Fatal("DNS positive control was never observed")
	}
	t.Log("isolated relay DNS positive control observed and drained")
	return func(t *testing.T) {
		t.Helper()
		if n := count(t); n != 0 {
			t.Fatalf("actual relay proof attempted %d DNS queries", n)
		}
		t.Log("isolated relay DNS sink observed no query")
	}
}

// Verify encrypted signaling and actual bidirectional SRTP through the real
// product Conn, not just its connected event. These are synthetic RTP payloads,
// not decoded audio/video or a live Telegram call. Only a literal loopback TURN
// server (and ignored loopback STUN decoy) is given to the production transport.
func TestRelayOnlyEncryptedCallCarriesActualRTP(t *testing.T) {
	noDNS := observeIsolatedRelayDNS(t, "uno-relay-media-probe.invalid.")
	server, address, user, password := startTURNServer(t)
	endpoints := turnEndpoints(t, address, user, password)
	decoy, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = decoy.Close() })
	decoyAddr := decoy.LocalAddr().(*net.UDPAddr)
	control := []byte("synthetic relay decoy control")
	if err := decoy.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if n, err := decoy.WriteTo(control, decoyAddr); err != nil || n != len(control) {
		t.Fatal("STUN decoy control could not send")
	}
	buf := make([]byte, 2048)
	if n, from, err := decoy.ReadFrom(buf); err != nil || string(buf[:n]) != string(control) || from.String() != decoyAddr.String() {
		t.Fatal("STUN decoy control could not receive the known datagram")
	}
	t.Log("isolated relay STUN decoy positive control observed and drained")
	endpoints = append(endpoints, &tg.PhoneConnectionWebrtc{Stun: true, IP: "127.0.0.1", Port: decoyAddr.Port})
	servers := relayServers(endpoints)
	if len(servers) != 1 || len(servers[0].URLs) != 1 || servers[0].URLs[0] != "turn:"+address+"?transport=udp" {
		t.Fatal("proof config is not exclusively the fixture TURN server")
	}

	ctx, stop := context.WithTimeout(t.Context(), 20*time.Second)
	defer stop()
	var queues [2]chan *tg.UpdatePhoneCallSignalingData
	var clients [2]*Client
	var states [2]*call
	var conns [2]*Conn
	var logs [2]candidateLog
	var key [256]byte
	for i := range key {
		key[i] = byte(i) // deterministic synthetic post-DH shared key, never a real call key
	}
	for i := range clients {
		queues[i] = make(chan *tg.UpdatePhoneCallSignalingData, 128)
		clients[i], states[i] = relayProofClient(t, ctx, queues[i], i == 0)
		conn, err := clients[i].startCall(states[i], key[:], endpoints)
		if err != nil {
			t.Fatal(err)
		}
		conns[i] = conn
	}

	connected := make(chan int, 4)
	received := make(chan relayProofRTP, 32)
	for i, conn := range conns {
		conn.OnConnected(func() { connected <- i })
		// Install readers before delivering the first signaling message. This
		// models the product's queued delivery after callbacks are registered.
		conn.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
			go func() {
				if err := track.SetReadDeadline(time.Now().Add(10 * time.Second)); err != nil {
					received <- relayProofRTP{destination: i, err: err}
					return
				}
				for range 3 {
					pkt, _, err := track.ReadRTP()
					received <- relayProofRTP{destination: i, kind: track.Kind(), codec: track.Codec().MimeType, packet: pkt, err: err}
					if err != nil {
						return
					}
				}
			}()
		})
	}
	var pumps sync.WaitGroup
	signalErrors := make(chan error, 2)
	for source := range queues {
		pumps.Add(1)
		go func() {
			defer pumps.Done()
			// Independent observer to verify the actual encrypted wire's candidate
			// class without changing the receiving Client's acknowledgment state.
			observer := newSignalingEncryption(key[:], source != 0)
			for {
				select {
				case <-ctx.Done():
					return
				case update := <-queues[source]:
					frames, err := observer.decryptMessages(update.Data)
					if err != nil {
						signalErrors <- err
						return
					}
					for _, frame := range frames {
						logs[source].record(frame)
					}
					if err := clients[1-source].HandleSignalingData(ctx, update); err != nil {
						signalErrors <- err
						return
					}
				}
			}
		}()
	}
	defer func() { stop(); pumps.Wait() }()

	ready := map[int]bool{}
	for len(ready) != 2 {
		select {
		case <-ctx.Done():
			t.Fatalf("encrypted relay call not connected: %v", ready)
		case err := <-signalErrors:
			t.Fatal(err)
		case side := <-connected:
			ready[side] = true
		}
	}
	for i, conn := range conns {
		pair, err := conn.ice.GetSelectedCandidatePair()
		if err != nil || pair == nil || pair.Local.Typ != webrtc.ICECandidateTypeRelay || pair.Remote.Typ != webrtc.ICECandidateTypeRelay ||
			!net.ParseIP(pair.Local.Address).IsLoopback() || !net.ParseIP(pair.Remote.Address).IsLoopback() {
			t.Fatalf("side %d did not select two fixture relay endpoints", i)
		}
	}
	if n := server.AllocationCount(); n < 2 {
		t.Fatalf("only %d active real TURN allocations", n)
	}

	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	seen := make(map[[2]int]map[uint16]bool)
	var n uint16
	complete := 0
	for complete != 4 {
		select {
		case <-ctx.Done():
			t.Fatalf("missing media directions/kinds: %v", seen)
		case err := <-signalErrors:
			t.Fatal(err)
		case <-ticker.C:
			n++
			for source, conn := range conns {
				if err := conn.AudioTrack().WriteRTP(relayProofPacket(source, webrtc.RTPCodecTypeAudio, n)); err != nil {
					t.Fatal(err)
				}
				if err := conn.VideoTrack().WriteRTP(relayProofPacket(source, webrtc.RTPCodecTypeVideo, n)); err != nil {
					t.Fatal(err)
				}
			}
		case event := <-received:
			if event.err != nil || event.packet == nil {
				t.Fatalf("side %d kind %v RTP: %v", event.destination, event.kind, event.err)
			}
			if event.kind != webrtc.RTPCodecTypeAudio && event.kind != webrtc.RTPCodecTypeVideo {
				t.Fatal("unexpected media kind")
			}
			source := 1 - event.destination
			want := relayProofPacket(source, event.kind, event.packet.SequenceNumber)
			ssrc, payloadType, mime := conns[source].AudioSSRC(), uint8(111), webrtc.MimeTypeOpus
			if event.kind == webrtc.RTPCodecTypeVideo {
				ssrc, payloadType, mime = conns[source].VideoSSRC(), 100, webrtc.MimeTypeVP8
			}
			if event.packet.SSRC != ssrc || event.packet.PayloadType != payloadType || !strings.EqualFold(event.codec, mime) ||
				event.packet.Timestamp != want.Timestamp || event.packet.SequenceNumber == 0 || event.packet.SequenceNumber > n ||
				string(event.packet.Payload) != string(want.Payload) {
				t.Fatalf("side %d received wrong kind/codec/source/sequence/timestamp/payload", event.destination)
			}
			scope := [2]int{event.destination, int(event.kind)}
			if seen[scope] == nil {
				seen[scope] = make(map[uint16]bool)
			}
			if seen[scope][event.packet.SequenceNumber] {
				t.Fatal("duplicate RTP cannot satisfy media proof")
			}
			seen[scope][event.packet.SequenceNumber] = true
			if len(seen[scope]) == 3 {
				complete++
			}
		}
	}
	t.Log("actual bidirectional media: 3 distinct matching RTP packets for each audio/video direction")
	for i, conn := range conns {
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-conn.Gathered():
		}
		conn.mu.Lock()
		wantCandidates := conn.relayCandidates
		conn.mu.Unlock()
		for len(logs[i].snapshot()) < wantCandidates {
			select {
			case <-ctx.Done():
				t.Fatal("missing emitted candidate receipt")
			case <-time.After(time.Millisecond):
			}
		}
		lines := logs[i].snapshot()
		if len(lines) != wantCandidates || len(lines) == 0 || conn.RelayUnavailable() {
			t.Fatal("missing gathered relay signal")
		}
		for _, line := range lines {
			candidate, err := parseCandidate(line)
			if err != nil || candidate.Typ != webrtc.ICECandidateTypeRelay || !net.ParseIP(candidate.Address).IsLoopback() {
				t.Fatal("non-fixture or non-relay candidate in encrypted signaling")
			}
		}
	}
	t.Log("actual selected relay pairs and every emitted candidate matched fixture relay endpoints")
	// Discard through the real local Client and wait for TURN allocations, not
	// merely a disconnected callback. The Go test's own timeout also bounds cleanup.
	for _, client := range clients {
		if err := client.Discard(ctx, DiscardHangup); err != nil {
			t.Fatal(err)
		}
	}
	// Close the transport before retiring the signaling pumps, then surface
	// any observer error that arose outside the active RTP assertion loop.
	stop()
	pumps.Wait()
	select {
	case err := <-signalErrors:
		t.Fatal(err)
	default:
	}
	deadline := time.Now().Add(5 * time.Second)
	for server.AllocationCount() != 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if n := server.AllocationCount(); n != 0 {
		t.Fatalf("%d TURN allocations remained after discard", n)
	}
	if err := decoy.SetReadDeadline(time.Now().Add(100 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if n, _, err := decoy.ReadFrom(make([]byte, 2048)); err == nil || n != 0 {
		t.Fatal("the ignored STUN fixture received a datagram")
	} else if ne, ok := err.(net.Error); !ok || !ne.Timeout() {
		t.Fatal(err)
	}
	noDNS(t)
	t.Log("actual local TURN: encrypted signaling, 3 distinct RTP packets per audio/video direction; relay pairs, no decoy datagrams, zero allocations after discard")
}

// A nonempty but incorrect or expired TURN secret must fail at real allocation,
// not pass because the test gave an endpoint that relayServers refused up front.
func TestRelayOnlyRejectsBadAndExpiredTURNCredentials(t *testing.T) {
	noDNS := observeIsolatedRelayDNS(t, "uno-relay-credential-probe.invalid.")
	for _, name := range []string{"wrong-password", "already-expired"} {
		t.Run(name, func(t *testing.T) {
			server, address, user, password, attempts := startObservedTURNServer(t)
			if name == "wrong-password" {
				password += "-incorrect"
			} else {
				var err error
				user, password, err = turn.GenerateLongTermCredentials(turnSecret, -time.Hour)
				if err != nil {
					t.Fatal(err)
				}
			}
			endpoints := turnEndpoints(t, address, user, password)
			if servers := relayServers(endpoints); len(servers) != 1 || len(servers[0].URLs) != 1 || servers[0].URLs[0] != "turn:"+address+"?transport=udp" {
				t.Fatal("invalid fixture: bad credentials must reach the real loopback TURN gatherer")
			}
			ctx, stop := context.WithTimeout(t.Context(), 12*time.Second)
			defer stop()
			queue := make(chan *tg.UpdatePhoneCallSignalingData, 128)
			client, state := relayProofClient(t, ctx, queue, true)
			var key [256]byte
			conn, err := client.startCall(state, key[:], endpoints)
			if err != nil {
				t.Fatalf("fixture did not exercise allocation: %v", err)
			}
			select {
			case <-ctx.Done():
				t.Fatal("credential refusal did not terminate gathering before deadline")
			case <-conn.Gathered():
			}
			if attempts.Load() == 0 {
				t.Fatal("the real TURN server never saw an authentication attempt")
			}
			if !conn.RelayUnavailable() || conn.State() == "connected" || server.AllocationCount() != 0 {
				t.Fatal("bad or expired credentials did not fail closed")
			}
			if err := client.Discard(ctx, DiscardHangup); err != nil {
				t.Fatal(err)
			}
			conn.mu.Lock()
			candidateCount := conn.relayCandidates
			conn.mu.Unlock()
			// Graceful close has drained candidate callbacks. Inspect the whole
			// queued encrypted wire, including signals that raced discard.
			observer := newSignalingEncryption(key[:], false)
			var log candidateLog
			for len(queue) > 0 {
				frames, err := observer.decryptMessages((<-queue).Data)
				if err != nil {
					t.Fatal(err)
				}
				for _, frame := range frames {
					log.record(frame)
				}
			}
			if candidateCount != 0 || len(log.snapshot()) != 0 {
				t.Fatal("credential refusal emitted an ICE candidate before or during discard")
			}
			if server.AllocationCount() != 0 {
				t.Fatal("credential refusal left an allocation")
			}
			noDNS(t)
			t.Log("actual local TURN credential refused; gathering finished, no advertised candidates or allocation")
		})
	}
	// Subtest cleanups have closed both servers; the shared DNS sink remains.
	noDNS(t)
}
