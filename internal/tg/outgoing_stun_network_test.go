package tg

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/tg"
	"github.com/pion/turn/v5"

	"uno/internal/remote/calls"
)

// RFC 3526 test prime; all MTProto RPCs are in-process fixtures.
const rfc3526Prime2048 = "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD1" +
	"29024E088A67CC74020BBEA63B139B22514A08798E3404DD" +
	"EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245" +
	"E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
	"EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3D" +
	"C2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F" +
	"83655D23DCA3AD961C62F356208552BB9ED529077096966D" +
	"670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B" +
	"E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9" +
	"DE2BCBF6955817183995497CEA956AE515D2261898FA0510" +
	"15728E5A8AACAA68FFFFFFFFFFFFFFFF"

type stunCallFixture struct {
	manager                                    *Manager
	call                                       *outgoingCall
	endpoints                                  []tg.PhoneConnectionClass
	prime, gb                                  []byte
	request, confirm, signal, discard, invalid atomic.Int32
}

func (f *stunCallFixture) reject(reason string) error {
	f.invalid.Add(1)
	return errors.New(reason)
}

func (f *stunCallFixture) Invoke(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
	switch req := in.(type) {
	case *tg.MessagesGetDhConfigRequest:
		out.(*tg.MessagesDhConfigBox).DhConfig = &tg.MessagesDhConfig{G: 2, P: f.prime, Random: make([]byte, 256)}
	case *tg.PhoneRequestCallRequest:
		f.request.Add(1)
		user, ok := req.UserID.(*tg.InputUser)
		if !ok || user.UserID != f.call.user.UserID || user.AccessHash != f.call.user.AccessHash || req.Video != f.call.video {
			return f.reject("incorrect call user or mode")
		}
		out.(*tg.PhonePhoneCall).PhoneCall = &tg.PhoneCallWaiting{ID: 101, ParticipantID: 8, AccessHash: 33}
		// The real Uno Invoke wrapper records the waiting call before accepting.
		go func() {
			for f.call.input.Load() == nil {
				select {
				case <-f.call.ctx.Done():
					return
				case <-time.After(time.Millisecond):
				}
			}
			_ = f.manager.onPhoneCall(f.call.ctx, tg.Entities{}, &tg.UpdatePhoneCall{PhoneCall: &tg.PhoneCallAccepted{
				ID: 101, ParticipantID: 8, AccessHash: 33, GB: f.gb,
			}})
		}()
	case *tg.PhoneConfirmCallRequest:
		f.confirm.Add(1)
		if req.Peer.ID != 101 || req.Peer.AccessHash != 33 {
			return f.reject("incorrect call handle")
		}
		out.(*tg.PhonePhoneCall).PhoneCall = &tg.PhoneCall{ID: 101, ParticipantID: 8, P2PAllowed: true, Connections: f.endpoints}
	case *tg.PhoneSendSignalingDataRequest:
		f.signal.Add(1)
		// Encrypted signaling has a 16-byte message key and at least a
		// 5-byte encoded body. Authentication itself is covered by the
		// separate encrypted two-peer media test.
		if req.Peer.ID != 101 || req.Peer.AccessHash != 33 || len(req.Data) < 21 || json.Valid(req.Data) {
			return f.reject("incorrect signaling handle or frame")
		}
		out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
	case *tg.PhoneDiscardCallRequest:
		f.discard.Add(1)
		_, hangup := req.Reason.(*tg.PhoneCallDiscardReasonHangup)
		if req.Peer.ID != 101 || req.Peer.AccessHash != 33 || req.Video || f.call.video ||
			req.Duration != 0 || !hangup {
			return f.reject("incorrect pending-call discard")
		}
		out.(*tg.UpdatesBox).Updates = &tg.UpdatesTooLong{}
	default:
		return f.reject("unexpected fixture RPC")
	}
	return nil
}

// These listeners belong only to the isolated namespace used by the
// caller. The DNS positive/drain is mandatory before any call evidence.
func isolatedCallSinks(t *testing.T) (*net.UDPConn, func(*testing.T) int) {
	t.Helper()
	// Check before the positive DNS probe so a malformed harness cannot
	// accidentally issue that query using an ordinary host resolver.
	resolv, err := os.ReadFile("/etc/resolv.conf")
	if err != nil || string(resolv) != "nameserver 127.0.0.1\noptions timeout:1 attempts:1\n" ||
		os.Getenv("GODEBUG") != "netdns=go" {
		t.Fatal("requires the isolated loopback resolver")
	}
	dns, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 53})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dns.Close() })
	sink, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP("192.0.2.10")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sink.Close() })
	buf := make([]byte, 2048)
	dnsCount := func(t *testing.T) int {
		t.Helper()
		if err := dns.SetReadDeadline(time.Now().Add(200 * time.Millisecond)); err != nil {
			t.Fatal(err)
		}
		count := 0
		for {
			_, _, err := dns.ReadFromUDP(buf)
			if err != nil {
				if e, ok := err.(net.Error); !ok || !e.Timeout() {
					t.Fatal(err)
				}
				return count
			}
			count++
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	_, _ = net.DefaultResolver.LookupIPAddr(ctx, "uno-product-probe.invalid.")
	cancel()
	if n := dnsCount(t); n == 0 {
		t.Fatal("DNS positive control failed")
	} else {
		t.Logf("DNS positive control: %d queries", n)
	}
	return sink, dnsCount
}

func TestOutgoingRealPathSTUNNetwork(t *testing.T) {
	if os.Getenv("UNO_ISOLATED_CALL_TEST") != "1" {
		t.Skip("requires disposable isolated network; run test/calls/prove-product-stun.sh")
	}
	// Network proof is deliberately independent of the admission switch;
	// disabling or enabling normal builds must never skip this test.
	sink, dnsCount := isolatedCallSinks(t)
	port := sink.LocalAddr().(*net.UDPAddr).Port
	buf := make([]byte, 2048)
	prime, ok := new(big.Int).SetString(rfc3526Prime2048, 16)
	if !ok {
		t.Fatal("bad fixture prime")
	}
	exp := new(big.Int).Lsh(big.NewInt(1), 2040)
	gb := new(big.Int).Exp(big.NewInt(2), exp, prime).FillBytes(make([]byte, 256))
	// Relay-only: an endpoint list with no turn entry has no path that keeps the
	// address private, so the call is refused before ICE and nothing is sent to
	// the direct endpoint it was offered. This is the property the product claim
	// rests on, and it is measured from outside the process, not from a log line.
	cases := []struct {
		name      string
		endpoints []tg.PhoneConnectionClass
	}{
		{name: "voice-no-endpoints"},
		{name: "voice-stun-only", endpoints: []tg.PhoneConnectionClass{
			&tg.PhoneConnectionWebrtc{Stun: true, IP: "192.0.2.10", Port: port}}},
		{name: "voice-reflector-only", endpoints: []tg.PhoneConnectionClass{
			&tg.PhoneConnection{IP: "192.0.2.10", Port: port, PeerTag: []byte{1, 2, 3, 4}}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
			defer cancel()
			c := &outgoingCall{id: "fixture", account: "42", ctx: ctx, stop: cancel, hub: NewHub(), user: tg.InputUser{UserID: 8}}
			m := &Manager{outgoing: c}
			f := &stunCallFixture{manager: m, call: c, endpoints: tc.endpoints, prime: prime.Bytes(), gb: gb}
			c.rpc = f
			// Same constructor and Request/Invoke/Handle path as actual Manager.
			// Only the account RPC and remote peer are fixtures; ICE is real.
			c.client = newRemoteCallClient(c)
			conn, err := c.client.Request(ctx, &c.user)
			if conn != nil {
				defer conn.Close()
			}
			// The privacy assertion comes first on purpose: if a build ever
			// sends to a direct endpoint, the failure has to say that, not
			// report whatever error came back afterwards.
			_ = sink.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
			if _, _, err := sink.ReadFromUDP(buf); err == nil {
				t.Fatal("a refused call still sent a packet to a direct endpoint")
			} else if e, ok := err.(net.Error); !ok || !e.Timeout() {
				t.Fatal(err)
			}
			if n := dnsCount(t); n != 0 {
				t.Fatalf("refused call made %d DNS queries", n)
			}
			if !errors.Is(err, calls.ErrNoRelay) {
				t.Fatalf("call with %d endpoint(s) = %v; want ErrNoRelay", len(tc.endpoints), err)
			}
			if f.request.Load() != 1 || f.confirm.Load() != 1 || f.invalid.Load() != 0 {
				t.Fatal("the refusal did not come from the real outgoing path")
			}
			t.Log("relay-only refusal: no packet and no DNS left the machine")
		})
	}
}

// Exercise the actual outgoing call lifecycle after the real TURN allocator
// succeeds. An isolated peer purposely never answers ICE; cancellation must
// release the allocation/remote request, not wait for negotiation to expire.
func TestOutgoingRelayCancellation(t *testing.T) {
	if os.Getenv("UNO_ISOLATED_CALL_TEST") != "1" {
		t.Skip("requires disposable isolated network; run inside the product STUN proof sandbox")
	}
	sink, dnsCount := isolatedCallSinks(t)
	// The locally bound direct-endpoint sink must also observe a known
	// datagram before it can attest to the absence of call traffic.
	control := []byte("synthetic isolated decoy control")
	if err := sink.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if n, err := sink.WriteToUDP(control, sink.LocalAddr().(*net.UDPAddr)); err != nil || n != len(control) {
		t.Fatal("direct-decoy positive control could not send")
	}
	buf := make([]byte, 2048)
	if n, from, err := sink.ReadFromUDP(buf); err != nil || string(buf[:n]) != string(control) ||
		from.String() != sink.LocalAddr().String() {
		t.Fatal("direct-decoy positive control could not observe the known datagram")
	}
	t.Log("isolated cancellation DNS/direct-decoy positive controls observed and drained")
	listener, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	const secret = "uno-local-cancel-fixture"
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: "uno.test", AuthHandler: turn.NewLongTermAuthHandler(secret, nil),
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn:            listener,
			PermissionHandler:     func(_ net.Addr, target net.IP) bool { return target.IsLoopback() },
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: net.ParseIP("127.0.0.1"), Address: "127.0.0.1"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close() })
	if server.AllocationCount() != 0 {
		t.Fatal("new TURN fixture already has allocations")
	}
	host, portText, err := net.SplitHostPort(listener.LocalAddr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	user, password, err := turn.GenerateLongTermCredentials(secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	endpoints := []tg.PhoneConnectionClass{
		&tg.PhoneConnectionWebrtc{Turn: true, IP: host, Port: port, Username: user, Password: password},
		&tg.PhoneConnectionWebrtc{Stun: true, IP: "192.0.2.10", Port: sink.LocalAddr().(*net.UDPAddr).Port},
	}
	prime, ok := new(big.Int).SetString(rfc3526Prime2048, 16)
	if !ok {
		t.Fatal("bad fixture prime")
	}
	gb := new(big.Int).Exp(big.NewInt(2), new(big.Int).Lsh(big.NewInt(1), 2040), prime).FillBytes(make([]byte, 256))
	ctx, stop := context.WithTimeout(t.Context(), 40*time.Second)
	defer stop()
	c := &outgoingCall{id: "fixture", account: "42", ctx: ctx, stop: stop, hub: NewHub(),
		user: tg.InputUser{UserID: 8}, media: &callMedia{ready: make(chan struct{}, 1)}, signals: make(chan *tg.UpdatePhoneCallSignalingData, 64)}
	m := &Manager{outgoing: c}
	f := &stunCallFixture{manager: m, call: c, endpoints: endpoints, prime: prime.Bytes(), gb: gb}
	c.rpc = f
	c.client = newRemoteCallClient(c)
	c.media.ready <- struct{}{}
	done := make(chan struct{})
	go func() { defer close(done); c.run() }()
	t.Cleanup(func() {
		stop()
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Error("canceled outgoing worker still running at cleanup deadline")
		}
	})

	until := time.NewTimer(12 * time.Second)
	defer until.Stop()
	clock := time.NewTicker(15 * time.Millisecond)
	defer clock.Stop()
	for server.AllocationCount() == 0 || f.signal.Load() == 0 {
		select {
		case <-done:
			t.Fatal("outgoing call ended before real allocation/signaling")
		case <-until.C:
			t.Fatal("no real relay allocation and signaling before deadline")
		case <-clock.C:
		}
	}
	if f.request.Load() != 1 || f.confirm.Load() != 1 || f.discard.Load() != 0 || f.invalid.Load() != 0 {
		t.Fatal("real outgoing request/confirm did not reach the expected cancellation boundary")
	}
	m.EndOutgoingCall("other", "42")
	m.EndOutgoingCall("fixture", "other")
	if ctx.Err() != nil || server.AllocationCount() == 0 {
		t.Fatal("an unrelated UI request canceled the allocation or lifetime")
	}
	if c.media.outAudio.Load() != nil || c.media.outVideo.Load() != nil {
		t.Fatal("pending call projected media before a peer answered")
	}
	m.EndOutgoingCall("fixture", "42")
	if ctx.Err() == nil {
		t.Fatal("the matching cancellation did not retire the call lifetime")
	}
	select {
	case <-done:
	case <-time.After(8 * time.Second):
		t.Fatal("outgoing worker did not finish within cancellation deadline")
	}
	signals := f.signal.Load()
	if f.discard.Load() != 1 || f.invalid.Load() != 0 {
		t.Fatalf("discard attempts=%d invalid RPCs=%d; want 1 and 0", f.discard.Load(), f.invalid.Load())
	}
	// Even an exact late signaling update from this retired call must not
	// enter its queue or trigger new network work.
	queued := len(c.signals)
	if input := c.input.Load(); input == nil || input.ID != 101 || input.AccessHash != 33 || queued != 0 {
		t.Fatal("incorrect retired call identity or queued signals")
	}
	if err := m.onCallSignal(t.Context(), tg.Entities{}, &tg.UpdatePhoneCallSignalingData{
		PhoneCallID: 101, Data: []byte("synthetic retired signal"),
	}); err != nil || len(c.signals) != queued {
		t.Fatal("a retired call accepted late signaling")
	}
	checkRetired := func() {
		t.Helper()
		if f.signal.Load() != signals || f.discard.Load() != 1 || f.invalid.Load() != 0 ||
			c.media.outAudio.Load() != nil || c.media.outVideo.Load() != nil {
			t.Fatal("retired pending call projected media or continued signaling/discard RPCs")
		}
	}
	// Allow already-running TURN deallocation traffic, then require stable
	// zero allocations and no new signaling throughout both observations.
	deadline := time.Now().Add(5 * time.Second)
	for server.AllocationCount() != 0 && time.Now().Before(deadline) {
		checkRetired()
		time.Sleep(15 * time.Millisecond)
	}
	checkRetired()
	if n := server.AllocationCount(); n != 0 {
		t.Fatalf("relay allocations remaining after cancellation: %d", n)
	}
	quietUntil := time.Now().Add(250 * time.Millisecond)
	for {
		checkRetired()
		if server.AllocationCount() != 0 {
			t.Fatal("retired call recreated an allocation")
		}
		if !time.Now().Before(quietUntil) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := sink.SetReadDeadline(time.Now().Add(200 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := sink.ReadFromUDP(make([]byte, 2048)); err == nil {
		t.Fatal("canceling the real relay call sent a packet to the ignored STUN endpoint")
	} else if e, ok := err.(net.Error); !ok || !e.Timeout() {
		t.Fatal(err)
	}
	if n := dnsCount(t); n != 0 {
		t.Fatalf("relay cancellation made %d DNS queries", n)
	}
	checkRetired()
	if server.AllocationCount() != 0 {
		t.Fatal("retired call allocated a relay during the egress observation")
	}
	t.Log("relay cancellation: no DNS or direct-decoy datagrams observed")
	t.Log("real outgoing allocated relay canceled, exact discard, no remaining allocations or signaling")
}
