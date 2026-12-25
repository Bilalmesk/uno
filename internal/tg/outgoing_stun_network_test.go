package tg

import (
	"context"
	"errors"
	"math/big"
	"net"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/tg"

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
	manager                  *Manager
	call                     *outgoingCall
	endpoints                []tg.PhoneConnectionClass
	prime, gb                []byte
	request, confirm, signal atomic.Int32
}

func (f *stunCallFixture) Invoke(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
	switch req := in.(type) {
	case *tg.MessagesGetDhConfigRequest:
		out.(*tg.MessagesDhConfigBox).DhConfig = &tg.MessagesDhConfig{G: 2, P: f.prime, Random: make([]byte, 256)}
	case *tg.PhoneRequestCallRequest:
		f.request.Add(1)
		if req.Video != f.call.video {
			return errors.New("incorrect call mode")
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
		if req.Peer.ID != 101 {
			return errors.New("incorrect call handle")
		}
		out.(*tg.PhonePhoneCall).PhoneCall = &tg.PhoneCall{ID: 101, ParticipantID: 8, P2PAllowed: true, Connections: f.endpoints}
	case *tg.PhoneSendSignalingDataRequest:
		f.signal.Add(1)
		out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
	default:
		return errors.New("unexpected fixture RPC")
	}
	return nil
}

func TestOutgoingRealPathSTUNNetwork(t *testing.T) {
	if os.Getenv("UNO_ISOLATED_CALL_TEST") != "1" {
		t.Skip("requires disposable isolated network; run test/calls/prove-product-stun.sh")
	}
	// Network proof is deliberately independent of the admission switch;
	// disabling or enabling normal builds must never skip this test.
	dns, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 53})
	if err != nil {
		t.Fatal(err)
	}
	defer dns.Close()
	sink, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP("192.0.2.10")})
	if err != nil {
		t.Fatal(err)
	}
	defer sink.Close()
	port := sink.LocalAddr().(*net.UDPAddr).Port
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
			if f.request.Load() != 1 || f.confirm.Load() != 1 {
				t.Fatal("the refusal did not come from the real outgoing path")
			}
			t.Log("relay-only refusal: no packet and no DNS left the machine")
		})
	}
}
