package tg

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram/calls"
	"github.com/gotd/td/tg"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"

	"uno/internal/store"
)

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
		if _, err := api.PhoneConfirmCall(ctx, &tg.PhoneConfirmCallRequest{}); !errors.Is(err, errCallPrivate) {
			t.Fatalf("ignored relay-only policy: %v", err)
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

type noDialFixture struct{ requests int }

func (f *noDialFixture) Request(context.Context, tg.InputUserClass) (*calls.Conn, error) {
	f.requests++
	return nil, errors.New("synthetic dial")
}

func (*noDialFixture) Handle(context.Context, *tg.UpdatePhoneCall) error { return nil }

func (*noDialFixture) HandleSignalingData(context.Context, *tg.UpdatePhoneCallSignalingData) error {
	return nil
}

func TestCancelledCallNeverDialsWhenMediaBecomesReady(t *testing.T) {
	// Both events are ready when run enters the select. Repeat so a
	// regression cannot hide behind select's randomized branch choice.
	for range 100 {
		ctx, stop := context.WithCancel(t.Context())
		client := &noDialFixture{}
		c := &outgoingCall{
			id: "attempt", account: "42", ctx: ctx, stop: stop, hub: NewHub(),
			media: &callMedia{ready: make(chan struct{}, 1)}, client: client,
		}
		m := &Manager{outgoing: c}
		m.EndOutgoingCall(c.id, c.account)
		c.media.ready <- struct{}{}
		c.run()
		if client.requests != 0 {
			t.Fatal("dialed after cancellation before local media readiness")
		}
	}
}

func TestReadyCallReachesSyntheticDial(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	client := &noDialFixture{}
	c := &outgoingCall{
		id: "attempt", account: "42", ctx: ctx, stop: stop, hub: NewHub(),
		media: &callMedia{ready: make(chan struct{}, 1)}, client: client,
	}
	c.media.ready <- struct{}{}
	c.run()
	if client.requests != 1 {
		t.Fatalf("expected exactly one synthetic dial, got %d", client.requests)
	}
}
