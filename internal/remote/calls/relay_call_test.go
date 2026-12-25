package calls

import (
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"github.com/pion/turn/v5"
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
	pc, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen for turn: %v", err)
	}
	server, err := turn.NewServer(turn.ServerConfig{
		Realm:       turnRealm,
		AuthHandler: turn.NewLongTermAuthHandler(turnSecret, nil),
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn: pc,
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
	return server, pc.LocalAddr().String(), user, password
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
// The other half, that the call ends with a reason rather than hanging, depends
// on the ICE consent timeout and is a separate bounded test.
func TestLosingTheRelayNeverProducesADirectCandidate(t *testing.T) {
	server, address, user, password := startTURNServer(t)
	endpoints := turnEndpoints(t, address, user, password)

	caller, callee, callerSent, calleeSent := connectPair(t, endpoints)
	defer func() {
		_ = caller.Close()
		_ = callee.Close()
	}()

	if err := server.Close(); err != nil {
		t.Fatalf("close turn: %v", err)
	}
	time.Sleep(3 * time.Second)

	for side, log := range map[string]*candidateLog{"caller": callerSent, "callee": calleeSent} {
		for _, line := range log.snapshot() {
			if !strings.Contains(line, "typ relay") {
				t.Fatalf("%s fell back to a direct candidate after the relay went away: %q", side, line)
			}
		}
	}
}
