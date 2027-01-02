package tg

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"

	"uno/internal/store"
)

func TestCallSignalQueueAdmission(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	c := &outgoingCall{ctx: ctx, stop: cancel, signals: make(chan *tg.UpdatePhoneCallSignalingData, 1)}
	c.input.Store(&tg.InputPhoneCall{ID: 7})
	m := &Manager{outgoing: c}
	const limit = 1 << 20
	u := &tg.UpdatePhoneCallSignalingData{PhoneCallID: 7, Data: make([]byte, limit+1)}
	send := func(update *tg.UpdatePhoneCallSignalingData) {
		t.Helper()
		if err := m.onCallSignal(ctx, tg.Entities{}, update); err != nil {
			t.Fatal(err)
		}
	}
	send(nil)
	send(u)
	if len(c.signals) != 0 || ctx.Err() != nil {
		t.Fatal("oversized packet reached the call")
	}
	u.Data = u.Data[:limit]
	u.Data[0] = 9
	send(u)
	u.Data[0] = 5
	u.PhoneCallID = 8
	select {
	case got := <-c.signals:
		if got.PhoneCallID != 7 || len(got.Data) != limit || cap(got.Data) != limit || got.Data[0] != 9 {
			t.Fatal("queued packet retained the source buffer or update")
		}
	default:
		t.Fatal("lost boundary packet")
	}
	u.PhoneCallID = 7
	u.Data = u.Data[:1]
	send(u)
	u.Data = u.Data[:limit+1]
	send(u)
	if ctx.Err() != nil {
		t.Fatal("oversize packet triggered queue overflow")
	}
	u.Data = u.Data[:1]
	send(u)
	if ctx.Err() == nil {
		t.Fatal("queue overflow must still stop the call")
	}
}

func TestOutgoingCallCapabilityAndAdmission(t *testing.T) {
	m, st := keepManager(t)
	if m.Status().Caps["outgoing_calls"] {
		t.Fatal("unready account advertises calling")
	}
	// Construct, but never connect, an isolated client. No account or network
	// is used; even the eligible request below supplies an invalid local SDP.
	m.client = telegram.NewClient(1, "fixture", telegram.Options{})
	m.self = &Self{ID: 42}
	life, stop := context.WithCancel(t.Context())
	defer stop()
	m.runContext = life
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	capabilityEvent := func() bool {
		t.Helper()
		timer := time.NewTimer(time.Second)
		defer timer.Stop()
		for {
			select {
			case event := <-events:
				if event.Type == "state" {
					return event.Data.(Status).Caps["outgoing_calls"]
				}
			case <-timer.C:
				t.Fatal("no state capability event")
				return false
			}
		}
	}
	m.setState(StateReady, "")
	if capabilityEvent() || m.Status().Caps["outgoing_calls"] {
		t.Fatal("unverified profile advertises calling")
	}
	m.profileVerified.Store(true)
	m.setState(StateReady, "")
	if capabilityEvent() != outgoingCallsEnabled || m.Status().Caps["outgoing_calls"] != outgoingCallsEnabled {
		t.Fatal("ready verified profile's capabilities disagree with build flag")
	}
	if m.Status().CallsBuild != outgoingCallsBuild {
		t.Fatal("ready verified profile lost its call build marker")
	}
	if err := st.UpsertPeer(store.Peer{Key: "user:8", Kind: store.KindUser, ID: 8, AccessHash: 32}); err != nil {
		t.Fatal(err)
	}
	if err := m.AuthorizeOutgoingCamera(t.Context(), "42", "user:8"); (err == nil) != outgoingCallsEnabled {
		t.Fatalf("same admission for camera preflight and call: %v", err)
	}
	if err := m.AuthorizeOutgoingCamera(t.Context(), "41", "user:8"); !errors.Is(err, ErrCallUnavailable) || m.activeOutgoing() != nil {
		t.Fatalf("camera preflight admitted wrong account or created call: %v", err)
	}
	for _, video := range []bool{false, true} {
		for _, account := range []string{"41", "42"} {
			answer, err := m.StartOutgoingCall(t.Context(), "fixture", account, "user:8", video, "invalid SDP")
			if answer != "" || !errors.Is(err, ErrCallUnavailable) || m.activeOutgoing() != nil {
				t.Fatalf("account=%s video=%v answer=%q err=%v; call must fail and release", account, video, answer, err)
			}
		}
	}
	// A valid synthetic voice offer reaches the real normal-build admission
	// and creates a loopback answer. Never apply that answer to the local
	// peer: Cancel must retire the pending media before any remote request.
	ctx, finish := context.WithTimeout(t.Context(), 5*time.Second)
	defer finish()
	var settings webrtc.SettingEngine
	settings.SetNet(&callLoopback{})
	settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	settings.SetIncludeLoopbackCandidate(true)
	window, err := webrtc.NewAPI(webrtc.WithSettingEngine(settings)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer window.Close()
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "fixture", "fixture")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := window.AddTrack(track); err != nil {
		t.Fatal(err)
	}
	offer, err := window.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if !outgoingCallsEnabled {
		// A normal held build must reject even a verified account with a
		// valid offer, not just a nil/unready fixture.
		if answer, err := m.StartOutgoingCall(ctx, "held-fixture", "42", "user:8", false, offer.SDP); answer != "" || !errors.Is(err, ErrCallUnavailable) || m.activeOutgoing() != nil {
			t.Fatalf("held build admitted verified local offer: %q %v", answer, err)
		}
		return
	}
	for _, id := range []string{"accepted-fixture", "second-fixture"} {
		// A cancel racing before admission is a harmless no-op. Without
		// applying the answer, the browser cannot connect the local leg.
		// Cancel after admission must drain the attempt, and the next must
		// be able to use the same account without retaining its handle.
		m.EndOutgoingCall(id, "42")
		answer, err := m.StartOutgoingCall(ctx, id, "42", "user:8", false, offer.SDP)
		if err != nil || !strings.Contains(answer, "a=candidate:") {
			t.Fatalf("eligible synthetic call did not reach loopback media: %v", err)
		}
		active := m.activeOutgoing()
		if active == nil || active.id != id || active.account != "42" || active.user.UserID != 8 || active.input.Load() != nil {
			t.Fatal("wrong call scope, or remote request before local media readiness")
		}
		m.EndOutgoingCall(id, "42")
		drained := make(chan struct{})
		go func() { m.background.Wait(); close(drained) }()
		select {
		case <-drained:
		case <-ctx.Done():
			t.Fatal("canceled media did not drain")
		}
		if m.activeOutgoing() != nil || active.input.Load() != nil {
			t.Fatal("canceled local media remained active or acquired a remote handle")
		}
	}
	stop()
	if m.Status().Caps["outgoing_calls"] {
		t.Fatal("retired run advertises calling")
	}
	if answer, err := m.StartOutgoingCall(t.Context(), "fixture", "42", "user:8", false, "invalid SDP"); answer != "" || !errors.Is(err, ErrCallUnavailable) {
		t.Fatalf("retired run admitted a call: %q %v", answer, err)
	}
	m.setState(StateNeedPhone, "")
	if capabilityEvent() {
		t.Fatal("sign-out event advertises calling")
	}
}

func TestCanceledCallCannotEnterRemoteDial(t *testing.T) {
	for _, ready := range []bool{false, true} {
		life, stop := context.WithCancel(t.Context())
		c := &outgoingCall{id: "fixture", account: "42", ctx: life, stop: stop,
			hub: NewHub(), media: &callMedia{ready: make(chan struct{}, 1)}}
		if ready {
			c.media.ready <- struct{}{}
		}
		// Deliberately no RPC or remote client: cancellation must win even
		// when local readiness and retirement are already simultaneously set.
		stop()
		c.run()
		if c.input.Load() != nil {
			t.Fatal("canceled local call acquired a remote handle")
		}
	}
}

func TestCallUser(t *testing.T) {
	p := store.Peer{Kind: store.KindUser, ID: 8, Key: "user:8", AccessHash: 32}
	if u, err := callUser(p, p.Key, 42); err != nil || u.UserID != 8 || u.AccessHash != 32 {
		t.Fatalf("input=%v err=%v", u, err)
	}
	for _, alter := range []func(*store.Peer){
		func(p *store.Peer) { p.Bot = true }, func(p *store.Peer) { p.Deleted = true }, func(p *store.Peer) { p.Self = true },
		func(p *store.Peer) { p.Kind = store.KindChat }, func(p *store.Peer) { p.ID = 42 }, func(p *store.Peer) { p.Key = "user:9" },
	} {
		bad := p
		alter(&bad)
		if _, err := callUser(bad, p.Key, 42); err == nil {
			t.Fatalf("called %+v", bad)
		}
	}
	if _, err := callUser(p, p.Key, 8); err == nil {
		t.Fatal("called saved messages")
	}
}

type phoneFixture struct{ video, p2p bool }

func (f *phoneFixture) Invoke(_ context.Context, in bin.Encoder, out bin.Decoder) error {
	res := out.(*tg.PhonePhoneCall)
	switch req := in.(type) {
	case *tg.PhoneRequestCallRequest:
		f.video = req.Video
		res.PhoneCall = &tg.PhoneCallWaiting{ID: 101, ParticipantID: 8, AccessHash: 33}
	case *tg.PhoneConfirmCallRequest:
		res.PhoneCall = &tg.PhoneCall{ID: 101, ParticipantID: 8, P2PAllowed: f.p2p}
	default:
		return errors.New("unexpected request")
	}
	return nil
}

func TestCallModePrivacyAndScopedEnd(t *testing.T) {
	for _, video := range []bool{false, true} {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		f := &phoneFixture{}
		c := &outgoingCall{id: "attempt-1", account: "42", ctx: ctx, stop: cancel, hub: NewHub(), user: tg.InputUser{UserID: 8}, video: video, rpc: f, signals: make(chan *tg.UpdatePhoneCallSignalingData, 1)}
		m := &Manager{outgoing: c}
		api := tg.NewClient(c)
		if _, err := api.PhoneRequestCall(ctx, &tg.PhoneRequestCallRequest{}); err != nil || f.video != video {
			t.Fatalf("video=%v err=%v", f.video, err)
		}
		if _, err := api.PhoneConfirmCall(ctx, &tg.PhoneConfirmCallRequest{}); err != nil {
			// p2p_allowed=false is the relay case, not a refusal: relay-only
			// calls continue over Telegram's relay.
			t.Fatalf("relay-only call refused: %v", err)
		}
		f.p2p = true
		if _, err := api.PhoneConfirmCall(ctx, &tg.PhoneConfirmCallRequest{}); err != nil {
			t.Fatal(err)
		}
		m.EndOutgoingCall("attempt-1", "41")
		m.EndOutgoingCall("attempt-2", "42")
		_ = m.onPhoneCall(ctx, tg.Entities{}, &tg.UpdatePhoneCall{PhoneCall: &tg.PhoneCallDiscarded{ID: 102}})
		_ = m.onCallSignal(ctx, tg.Entities{}, &tg.UpdatePhoneCallSignalingData{PhoneCallID: 102})
		if ctx.Err() != nil || len(c.signals) != 0 {
			t.Fatal("different call affected this one")
		}
		_ = m.onCallSignal(ctx, tg.Entities{}, &tg.UpdatePhoneCallSignalingData{PhoneCallID: 101})
		if len(c.signals) != 1 {
			t.Fatal("lost signal")
		}
		if video {
			m.EndOutgoingCall("attempt-1", "42")
		} else {
			_ = m.onPhoneCall(ctx, tg.Entities{}, &tg.UpdatePhoneCall{PhoneCall: &tg.PhoneCallDiscarded{ID: 101}})
		}
		if ctx.Err() == nil {
			t.Fatal("call did not stop")
		}
	}
}

// The second peer acts as the window. Loop its packets through the same
// bridge the Telegram leg uses, on localhost with no STUN or live account.
func TestCallMediaRoundTrip(t *testing.T) {
	for _, video := range []bool{false, true} {
		name := "voice"
		if video {
			name = "video"
		}
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			var settings webrtc.SettingEngine
			settings.SetNet(&callLoopback{})
			settings.SetIncludeLoopbackCandidate(true)
			settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
			pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(settings)).NewPeerConnection(webrtc.Configuration{})
			if err != nil {
				t.Fatal(err)
			}
			defer pc.Close()
			received := make(chan webrtc.RTPCodecType, 2)
			pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
				if pkt, _, err := track.ReadRTP(); err == nil && len(pkt.Payload) > 0 {
					received <- track.Kind()
				}
			})
			codecs := []webrtc.RTPCodecCapability{{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}}
			if video {
				codecs = append(codecs, webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000})
			}
			var tracks []*webrtc.TrackLocalStaticRTP
			for _, codec := range codecs {
				track, err := webrtc.NewTrackLocalStaticRTP(codec, codec.MimeType, "test")
				if err != nil {
					t.Fatal(err)
				}
				if _, err = pc.AddTrack(track); err != nil {
					t.Fatal(err)
				}
				tracks = append(tracks, track)
			}
			offer, err := pc.CreateOffer(nil)
			if err != nil {
				t.Fatal(err)
			}
			if err := pc.SetLocalDescription(offer); err != nil {
				t.Fatal(err)
			}
			if _, _, err := newCallMedia(ctx, cancel, offer.SDP, !video); err == nil {
				t.Fatal("accepted a mismatched camera request")
			}
			media, sdp, err := newCallMedia(ctx, cancel, offer.SDP, video)
			if err != nil {
				t.Fatal(err)
			}
			defer media.pc.Close()
			for _, line := range strings.Split(sdp, "\n") {
				if strings.HasPrefix(line, "a=candidate:") && !strings.Contains(line, " 127.0.0.1 ") {
					t.Fatal("non-loopback media candidate")
				}
			}
			media.outAudio.Store(media.audio)
			media.outVideo.Store(media.video)
			if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: sdp}); err != nil {
				t.Fatal(err)
			}
			select {
			case <-media.ready:
			case <-ctx.Done():
				t.Fatal("local call connection failed")
			}
			seen := map[webrtc.RTPCodecType]bool{}
			tick := time.NewTicker(20 * time.Millisecond)
			defer tick.Stop()
			var sequence uint16
			for len(seen) < len(tracks) {
				select {
				case <-ctx.Done():
					t.Fatalf("missing RTP, received %v", seen)
				case kind := <-received:
					seen[kind] = true
				case <-tick.C:
					sequence++
					for _, track := range tracks {
						if err := track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: sequence, Timestamp: uint32(sequence) * 960}, Payload: []byte{1, 2, 3}}); err != nil {
							t.Fatal(err)
						}
					}
				}
			}
		})
	}
}

func TestRelayRefusalEventCounts(t *testing.T) {
	c := &outgoingCall{id: "fixture", hub: NewHub()}
	events, unsubscribe := c.hub.Subscribe()
	defer unsubscribe()
	c.relayRefused(3, 1, 2)
	c.report("relay")
	select {
	case event := <-events:
		want := map[string]string{"id": "fixture", "phase": "relay", "turn": "3", "usable": "1", "reflectors": "2"}
		if event.Type != "outgoing_call" || !reflect.DeepEqual(event.Data, want) {
			t.Errorf("unexpected refusal event: %+v", event)
		}
	default:
		t.Fatal("missing refusal event")
	}
}
