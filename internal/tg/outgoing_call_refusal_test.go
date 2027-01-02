package tg

import (
	"context"
	"math/big"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tg"
)

// TestRelayRefusalFromRealOutgoingPath is the counterpart of
// TestRelayRefusalEventCounts, which calls relayRefused and report directly and
// therefore proves the event shape but not the route that produces it. This one
// runs the same Request/Invoke/Handle path the manager runs, with the account
// RPC as the only fixture, and reads the terminal event the window receives.
//
// Two refusals reach the window by different branches in run(): Telegram offers
// no configurable entry, so Request fails with a typed NoRelayError, or Telegram
// offers one and gathering finds no relay candidate, so the counts come from
// RelayCounts. Both must arrive as one event carrying counts and nothing else.
func TestRelayRefusalFromRealOutgoingPath(t *testing.T) {
	prime, ok := new(big.Int).SetString(rfc3526Prime2048, 16)
	if !ok {
		t.Fatal("bad fixture prime")
	}
	gb := new(big.Int).Exp(big.NewInt(2), new(big.Int).Lsh(big.NewInt(1), 2040), prime).FillBytes(make([]byte, 256))
	// An owned negative endpoint: a loopback UDP socket this test binds and
	// keeps for the whole case, so nothing else can take the port while it runs
	// and nothing ever answers an allocation on it.
	negative := negativeTURNEndpoint(t)
	for _, tc := range []struct {
		name      string
		endpoints []tg.PhoneConnectionClass
		turn      string
		usable    string
		// wait bounds the refusal itself. The gather in the second case runs
		// inside run(), so the test owns the deadline rather than inheriting
		// the worker's 16-second timer or a library's internal timeout: a gather
		// that never terminates has to fail here with that sentence, not hang a
		// shard or pass on a race.
		wait    time.Duration
		waitMsg string
	}{
		{
			// A turn entry without credentials is offered and unusable, which is
			// the case the old sentence could not distinguish from "Telegram sent
			// nothing": Request must refuse with turn=1, usable=0.
			name:      "offered but not configurable",
			endpoints: []tg.PhoneConnectionClass{&tg.PhoneConnectionWebrtc{Turn: true, IP: "192.0.2.10", Port: 3478}},
			turn:      "1",
			usable:    "0",
			wait:      10 * time.Second,
			waitMsg:   "the typed refusal never reached the window",
		},
		{
			// A configurable entry whose allocation cannot be made: Request
			// succeeds, gathering completes with no relay candidate, and the
			// counts have to survive from the confirmed offer to the window. The
			// socket never answers, so the gather ends by timing out rather than
			// by a refusal, which is why this case gets the longer deadline.
			name:      "configurable but gathering finds no candidate",
			endpoints: []tg.PhoneConnectionClass{&tg.PhoneConnectionWebrtc{Turn: true, IP: "127.0.0.1", Port: negative, Username: "u", Password: "p"}},
			turn:      "1",
			usable:    "1",
			wait:      15 * time.Second,
			waitMsg:   "gathering did not terminate within the test deadline, so the counts never reached the window",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, stop := context.WithTimeout(t.Context(), 40*time.Second)
			defer stop()
			c := &outgoingCall{
				id: "fixture", account: "42", ctx: ctx, stop: stop, hub: NewHub(),
				user:    tg.InputUser{UserID: 8},
				media:   &callMedia{ready: make(chan struct{}, 1)},
				signals: make(chan *tg.UpdatePhoneCallSignalingData, 64),
			}
			m := &Manager{outgoing: c}
			f := &stunCallFixture{manager: m, call: c, endpoints: tc.endpoints, prime: prime.Bytes(), gb: gb}
			c.rpc = f
			c.client = newRemoteCallClient(c)
			events, unsubscribe := c.hub.Subscribe()
			defer unsubscribe()
			c.media.ready <- struct{}{}
			done := make(chan struct{})
			go func() { defer close(done); c.run() }()
			t.Cleanup(func() {
				stop()
				select {
				case <-done:
				case <-time.After(10 * time.Second):
					t.Error("outgoing worker still running at cleanup deadline")
				}
			})

			// The window hears progress before the refusal: the waiting call
			// publishes "ringing" on the way in, so the test reads to the first
			// terminal phase instead of assuming the first event is the refusal.
			var data map[string]string
			var seen []string
			deadline := time.After(tc.wait)
		read:
			for {
				select {
				case event := <-events:
					if event.Type != "outgoing_call" {
						t.Fatalf("unexpected event type %q", event.Type)
					}
					payload, ok := event.Data.(map[string]string)
					if !ok {
						t.Fatalf("event payload = %T", event.Data)
					}
					if payload["id"] != "fixture" {
						t.Fatalf("event for another call reached the window: %v", payload)
					}
					seen = append(seen, payload["phase"])
					switch payload["phase"] {
					case "ringing", "connecting":
						continue
					}
					data = payload
					break read
				case <-deadline:
					t.Fatalf("%s (phases seen: %v)", tc.waitMsg, seen)
				}
			}
			want := map[string]string{
				"id": "fixture", "phase": "relay", "turn": tc.turn, "usable": tc.usable, "reflectors": "0",
			}
			if len(data) != len(want) {
				t.Fatalf("terminal event keys = %v", data)
			}
			for key, value := range want {
				if data[key] != value {
					t.Fatalf("terminal event %s = %q, want %q (%v)", key, data[key], value, data)
				}
			}
			// The refusal reaches the window with counts only. An address or a
			// credential here would put a peer's endpoint on screen.
			for key, value := range data {
				for _, leak := range []string{"192.0.2.10", "127.0.0.1", "turn:", "?transport=", "u:p"} {
					if strings.Contains(value, leak) {
						t.Fatalf("terminal event %s leaked %q: %q", key, leak, value)
					}
				}
			}
			// The window hears the call go out before it hears the refusal, and
			// every event on the way belongs to this call.
			if len(seen) < 2 || seen[0] != "ringing" || seen[len(seen)-1] != "relay" {
				t.Fatalf("event chronology = %v, want ringing ... relay", seen)
			}
			// The real route ran: one request, one confirm, and no RPC the
			// fixture did not expect.
			if f.request.Load() != 1 || f.confirm.Load() != 1 || f.invalid.Load() != 0 {
				t.Fatalf("request=%d confirm=%d invalid=%d", f.request.Load(), f.confirm.Load(), f.invalid.Load())
			}
			// The worker retires on its own once the refusal is published: the
			// window's event is not the last thing to happen, the call is
			// discarded exactly once and the goroutine ends.
			select {
			case <-done:
			case <-time.After(10 * time.Second):
				t.Fatal("the outgoing worker did not retire after the refusal")
			}
			if f.discard.Load() != 1 {
				t.Fatalf("discard attempts = %d, want exactly one", f.discard.Load())
			}
			if f.invalid.Load() != 0 {
				t.Fatalf("unexpected RPCs = %d", f.invalid.Load())
			}
			// A retired call must not publish again: drain and require silence.
			select {
			case extra := <-events:
				t.Fatalf("second event after the refusal: %+v", extra)
			case <-time.After(300 * time.Millisecond):
			}
		})
	}
}

// negativeTURNEndpoint binds a loopback UDP socket and holds it for the whole
// test, through the worker join and its cleanup. The endpoint the fixture offers
// is therefore one this test owns and keeps: no other process can bind the port
// while the case runs, and nothing on it ever answers an allocation. Releasing
// the socket afterwards is the cleanup's job, not the helper's.
func negativeTURNEndpoint(t *testing.T) int {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn.LocalAddr().(*net.UDPAddr).Port
}
