package tg

import (
	"context"
	"errors"
	"net"
	"strings"
	"sync/atomic"
	"time"

	"github.com/pion/transport/v4"
	"github.com/pion/transport/v4/stdnet"
	"github.com/pion/webrtc/v4"
)

// The browser leg needs no LAN interfaces, routing table or STUN discovery.
type callLoopback struct{ stdnet.Net }

func (*callLoopback) Interfaces() ([]*transport.Interface, error) {
	iface := transport.NewInterface(net.Interface{Index: 1, Name: "lo", Flags: net.FlagUp | net.FlagLoopback})
	iface.AddAddress(&net.IPNet{IP: net.IPv4(127, 0, 0, 1), Mask: net.CIDRMask(8, 32)})
	return []*transport.Interface{iface}, nil
}

// callMedia bridges the window's encoder/decoder to Telegram's RTP tracks.
// The browser leg is loopback-only. No media is copied through the UI pipe.
type callMedia struct {
	pc                 *webrtc.PeerConnection
	ready              chan struct{}
	audio, video       *webrtc.TrackLocalStaticRTP
	outAudio, outVideo atomic.Pointer[webrtc.TrackLocalStaticRTP]
}

func newCallMedia(ctx context.Context, stop context.CancelFunc, offer string, video bool) (*callMedia, string, error) {
	// The window sends the offer before gathering candidates. Only the
	// browser needs a destination, and the core supplies a loopback one.
	videoTracks := 0
	if video {
		videoTracks = 1
	}
	if strings.Contains(offer, "a=candidate:") || strings.Count(offer, "m=audio ") != 1 ||
		strings.Count(offer, "m=video ") != videoTracks || strings.Contains(offer, "m=application ") {
		return nil, "", errors.New("invalid local media offer")
	}
	var settings webrtc.SettingEngine
	settings.SetNet(&callLoopback{})
	settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	settings.SetLite(true)
	settings.SetICETimeouts(5*time.Second, 10*time.Second, 2*time.Second)
	// Restrict negotiation to the codecs used by gotd's one-to-one transport.
	var codecs webrtc.MediaEngine
	opus := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}
	vp8 := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}
	if err := codecs.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: opus, PayloadType: 111}, webrtc.RTPCodecTypeAudio); err != nil {
		return nil, "", err
	}
	if video {
		if err := codecs.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: vp8, PayloadType: 96}, webrtc.RTPCodecTypeVideo); err != nil {
			return nil, "", err
		}
	}
	api := webrtc.NewAPI(webrtc.WithSettingEngine(settings), webrtc.WithMediaEngine(&codecs))
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, "", err
	}
	ok := false
	defer func() {
		if !ok {
			_ = pc.Close()
		}
	}()
	media := &callMedia{pc: pc, ready: make(chan struct{}, 1)}
	var connectionEpoch atomic.Uint64
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		epoch := connectionEpoch.Add(1)
		switch state {
		case webrtc.PeerConnectionStateConnected:
			select {
			case media.ready <- struct{}{}:
			default:
			}
		case webrtc.PeerConnectionStateDisconnected:
			// A transient interruption on the local browser leg can recover.
			// Recheck the same peer connection, never dial a second call.
			time.AfterFunc(4*time.Second, func() {
				if connectionEpoch.Load() == epoch && pc.ConnectionState() == webrtc.PeerConnectionStateDisconnected {
					stop()
				}
			})
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			stop()
		}
	})
	pc.OnTrack(func(source *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		target := &media.outAudio
		if source.Kind() == webrtc.RTPCodecTypeVideo {
			target = &media.outVideo
		}
		copyCallPackets(source, target.Load)
	})
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer}); err != nil {
		return nil, "", err
	}
	add := func(codec webrtc.RTPCodecCapability, name string) (*webrtc.TrackLocalStaticRTP, error) {
		track, err := webrtc.NewTrackLocalStaticRTP(codec, name, "uno")
		if err != nil {
			return nil, err
		}
		sender, err := pc.AddTrack(track)
		if err != nil {
			return nil, err
		}
		go func() {
			for {
				if _, _, err := sender.ReadRTCP(); err != nil {
					return
				}
			}
		}()
		return track, nil
	}
	media.audio, err = add(opus, "audio")
	if err != nil {
		return nil, "", err
	}
	if video {
		media.video, err = add(vp8, "video")
		if err != nil {
			return nil, "", err
		}
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return nil, "", err
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		return nil, "", err
	}
	select {
	case <-ctx.Done():
		return nil, "", ctx.Err()
	case <-gathered:
	}
	sdp := pc.LocalDescription().SDP
	if !strings.Contains(sdp, "a=candidate:") || strings.Contains(sdp, "m=audio 0 ") || (video && strings.Contains(sdp, "m=video 0 ")) {
		return nil, "", errors.New("no compatible local call transport")
	}
	ok = true
	return media, sdp, nil
}

func (m *callMedia) receive(source *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
	track := m.audio
	if source.Kind() == webrtc.RTPCodecTypeVideo {
		track = m.video
	}
	go copyCallPackets(source, func() *webrtc.TrackLocalStaticRTP { return track })
}

// Drain the microphone while dialing, without queuing any pre-answer audio.
// RTP header extension IDs are specific to each leg of the connection.
func copyCallPackets(source *webrtc.TrackRemote, target func() *webrtc.TrackLocalStaticRTP) {
	for {
		packet, _, err := source.ReadRTP()
		if err != nil {
			return
		}
		if out := target(); out != nil {
			packet.Extension = false
			packet.Extensions = nil
			if err := out.WriteRTP(packet); err != nil {
				return
			}
		}
	}
}
