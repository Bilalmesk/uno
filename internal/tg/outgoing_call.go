package tg

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sync/atomic"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"uno/internal/remote/calls"

	"uno/internal/store"
)

var ErrCallUnavailable = errors.New("call unavailable for this account or chat")

// The capability and admission share this check, with m.mu held. A retired
// connection, incomplete logout or missing account must never expose a dial.
func (m *Manager) outgoingCallsAvailableLocked() bool {
	return outgoingCallsEnabled && m.st != nil && m.client != nil && m.client.API() != nil &&
		m.runContext != nil && m.runContext.Err() == nil && m.state == StateReady &&
		m.self != nil && m.self.ID > 0 && m.logoutCleanup == 0 && m.profileVerified.Load()
}

// One outgoing call per signed-in manager. The UI knows only its own random
// request ID. Telegram call handles and signaling data stay in the core.
type outgoingCall struct {
	id, account string
	user        tg.InputUser
	video       bool
	ctx         context.Context
	stop        context.CancelFunc
	hub         *Hub
	media       *callMedia
	rpc         tg.Invoker
	client      *calls.Client
	input       atomic.Pointer[tg.InputPhoneCall]
	remoteEnded atomic.Bool
	signals     chan *tg.UpdatePhoneCallSignalingData
	// relayDetail carries the endpoint counts of a relay refusal to the window,
	// so the first real call says what Telegram actually offered.
	relayDetail map[string]string
	// record receives the call's bounded summary, bound to the authorization
	// that started it.
	record func(calls.Summary)
}

func callUser(p store.Peer, key string, self int64) (tg.InputUser, error) {
	if p.Kind != store.KindUser || p.Self || p.Deleted || p.Bot || p.ID <= 0 || self <= 0 || p.ID == self ||
		p.Key != key || key != fmt.Sprintf("user:%d", p.ID) {
		return tg.InputUser{}, ErrCallUnavailable
	}
	return tg.InputUser{UserID: p.ID, AccessHash: p.AccessHash}, nil
}

// newRemoteCallClient is the single remote transport constructor for outgoing
// voice and video. Unlike the loopback bridge, this talks to the peer, and it
// does so only through Telegram's relay: no host or server-reflexive candidate
// is ever offered, so the other participant never learns this machine's
// address. A call Telegram gives no relay endpoint is refused, not dialled
// directly.
func newRemoteCallClient(c *outgoingCall) *calls.Client {
	return calls.NewClient(tg.NewClient(c), calls.Options{Summarize: c.record, Video: c.video})
}

// authorizeOutgoingCallLocked is the same account/peer admission for the
// camera preflight and actual call. It never opens a device or contacts Telegram.
func (m *Manager) authorizeOutgoingCallLocked(ctx context.Context, account, key string) (tg.InputUser, error) {
	if ctx.Err() != nil || !m.outgoingCallsAvailableLocked() || m.outgoing != nil ||
		account != fmt.Sprint(m.self.ID) {
		return tg.InputUser{}, ErrCallUnavailable
	}
	peer, err := m.st.GetPeer(key)
	if err != nil {
		return tg.InputUser{}, ErrCallUnavailable
	}
	return callUser(peer, key, m.self.ID)
}

// AuthorizeOutgoingCamera attests only current call eligibility to the shell.
// It neither grants camera access nor makes a call. Start rechecks admission.
func (m *Manager) AuthorizeOutgoingCamera(ctx context.Context, account, key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, err := m.authorizeOutgoingCallLocked(ctx, account, key)
	return err
}

func (m *Manager) StartOutgoingCall(ctx context.Context, id, account, key string, video bool, offer string) (string, error) {
	m.mu.Lock()
	user, err := m.authorizeOutgoingCallLocked(ctx, account, key)
	if err != nil {
		m.mu.Unlock()
		return "", err
	}
	lifetime, cancel := context.WithCancel(m.runContext)
	c := &outgoingCall{id: id, account: account, ctx: lifetime, stop: cancel, hub: m.hub,
		user: user, video: video, rpc: m.client.API().Invoker(), signals: make(chan *tg.UpdatePhoneCallSignalingData, 64)}
	c.record = m.callSummarizer()
	c.client = newRemoteCallClient(c)
	m.outgoing = c
	// StopForAccount waits for this call to release the old profile.
	m.background.Add(1)
	m.mu.Unlock()

	release := func() {
		defer m.background.Done()
		cancel()
		m.mu.Lock()
		if m.outgoing == c {
			m.outgoing = nil
		}
		m.mu.Unlock()
	}
	// Account retirement and HTTP cancellation both interrupt the local
	// negotiation. Once the answer is handed over, only the call lifetime
	// remains; the HTTP handler normally cancels its own context on return.
	negotiation, stopNegotiation := context.WithCancel(ctx)
	stopHook := context.AfterFunc(lifetime, stopNegotiation)
	media, answer, err := newCallMedia(negotiation, cancel, offer, video)
	stopHook()
	stopNegotiation()
	if err != nil || ctx.Err() != nil || lifetime.Err() != nil {
		if media != nil {
			_ = media.pc.Close()
		}
		release()
		return "", ErrCallUnavailable
	}
	c.media = media
	go func() {
		defer release()
		defer media.pc.Close()
		c.run()
	}()
	return answer, nil
}

func (m *Manager) EndOutgoingCall(id, account string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if c := m.outgoing; c != nil && c.id == id && c.account == account {
		c.stop()
	}
}

// gotd's Request defaults to a voice invitation. Set the actual mode and
// enforce Telegram's P2P policy before gotd can start gathering candidates.
// This transport cannot fall back to a Telegram reflector.
func (c *outgoingCall) Invoke(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
	if err := c.ctx.Err(); err != nil {
		return err
	}
	if request, ok := in.(*tg.PhoneRequestCallRequest); ok {
		request.Video = c.video
	}
	// The media callbacks also use this path, some with a background context.
	bounded, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	stop := context.AfterFunc(c.ctx, cancel)
	defer stop()
	if err := c.rpc.Invoke(bounded, in, out); err != nil {
		return err
	}
	reply, ok := out.(*tg.PhonePhoneCall)
	if !ok {
		return nil
	}
	switch p := reply.PhoneCall.(type) {
	case *tg.PhoneCallWaiting:
		if p.ID == 0 || p.ParticipantID != c.user.UserID {
			return ErrCallUnavailable
		}
		c.input.Store(&tg.InputPhoneCall{ID: p.ID, AccessHash: p.AccessHash})
		c.report("ringing")
	case *tg.PhoneCall:
		input := c.input.Load()
		if input == nil || p.ID != input.ID || p.ParticipantID != c.user.UserID {
			return ErrCallUnavailable
		}
		// p2p_allowed says whether the peer permits a direct path. Uno never
		// takes one, so it changes nothing here: the call continues over the
		// relay either way, and the relay is the only thing that can connect it.
		c.report("connecting")
	}
	return c.ctx.Err()
}

func (c *outgoingCall) report(phase string) {
	// Record the failing stage, without the peer, call ID or media settings.
	switch phase {
	case "media_timeout":
		log.Print("uno: outgoing call timed out waiting for local media")
	case "answer_timeout":
		log.Print("uno: outgoing call timed out waiting for an answer")
	case "relay_timeout":
		log.Print("uno: outgoing call relay timed out")
	case "signaling_failed":
		log.Print("uno: outgoing call signaling failed")
	case "failed":
		log.Print("uno: outgoing call setup failed")
	case "relay":
		log.Print("uno: outgoing call relay unavailable")
	case "private":
		log.Print("uno: outgoing call restricted by privacy settings")
	}
	data := map[string]string{"id": c.id, "phase": phase}
	for key, value := range c.relayDetail {
		data[key] = value
	}
	c.hub.Publish(Event{Type: "outgoing_call", Data: data})
}

// relayRefused records what Telegram offered, for a refusal the window can read.
func (c *outgoingCall) relayRefused(turn, usable, reflectors int) {
	c.relayDetail = map[string]string{
		"turn":       fmt.Sprint(turn),
		"usable":     fmt.Sprint(usable),
		"reflectors": fmt.Sprint(reflectors),
	}
}

func (c *outgoingCall) run() {
	phase := "ended"
	var started time.Time
	defer func() {
		c.stop()
		c.report(phase)
		if input := c.input.Load(); input != nil && !c.remoteEnded.Load() {
			duration := 0
			if !started.IsZero() {
				duration = int(time.Since(started).Seconds())
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, _ = tg.NewClient(c.rpc).PhoneDiscardCall(ctx, &tg.PhoneDiscardCallRequest{
				Peer: *input, Video: c.video, Duration: duration, Reason: &tg.PhoneCallDiscardReasonHangup{},
			})
		}
	}()
	// A missing device, a closed dialog or a failed local WebRTC handshake
	// must never make somebody else's phone ring.
	select {
	case <-c.ctx.Done():
		return
	case <-time.After(12 * time.Second):
		phase = "media_timeout"
		return
	case <-c.media.ready:
	}
	// A ready media signal can race Cancel; do not enter the remote dial
	// merely because the select chose the ready channel.
	if c.ctx.Err() != nil {
		return
	}
	ctx, cancel := context.WithTimeout(c.ctx, 42*time.Second)
	conn, err := c.client.Request(ctx, &c.user)
	cancel()
	if err != nil {
		var noRelay *calls.NoRelayError
		switch {
		case errors.As(err, &noRelay):
			// Telegram gave this call no configurable relay endpoint, so there is no path
			// that keeps the address private. Refuse it visibly, with the counts
			// that say which world we are in; never dial directly.
			c.relayRefused(noRelay.Turn, noRelay.Usable, noRelay.Reflectors)
			phase = "relay"
		case tgerr.Is(err, "USER_PRIVACY_RESTRICTED"):
			phase = "private"
		case c.ctx.Err() == nil && errors.Is(err, context.DeadlineExceeded):
			phase = "answer_timeout"
		case c.ctx.Err() == nil:
			phase = "failed"
		}
		return
	}
	defer func() {
		// Retire outgoing signaling immediately. A recently allocated relay may
		// not yet have registered its candidate; give that pending gather a
		// bounded chance to settle before stopping ICE. Established calls need
		// no additional wait. A lost allocation reply cannot confirm release.
		c.stop()
		if started.IsZero() {
			settle := time.NewTimer(time.Second)
			defer settle.Stop()
			select {
			case <-conn.Gathered():
			case <-settle.C:
			}
		}
		_ = conn.Close()
	}()
	// Signal delivery begins only once the receiver callbacks are installed.
	connected := make(chan struct{}, 1)
	conn.OnTrack(c.media.receive)
	conn.OnDisconnected(c.stop)
	conn.OnConnected(func() {
		select {
		case connected <- struct{}{}:
		default:
		}
	})
	timeout := time.NewTimer(16 * time.Second)
	defer timeout.Stop()
	gathered := conn.Gathered()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-timeout.C:
			phase = "relay_timeout"
			return
		case <-gathered:
			// Gathering finished without a relay candidate: the call has no
			// path, and it is not retried over a direct connection.
			gathered = nil
			if conn.RelayUnavailable() {
				c.relayRefused(c.client.RelayCounts())
				phase = "relay"
				return
			}
		case <-connected:
			if !started.IsZero() {
				continue
			}
			timeout.Stop()
			started = time.Now()
			c.media.outAudio.Store(conn.AudioTrack())
			if c.video {
				c.media.outVideo.Store(conn.VideoTrack())
				// Ask for a fresh keyframe after dropping the pre-answer frames.
				for _, receiver := range c.media.pc.GetReceivers() {
					if track := receiver.Track(); track != nil && track.Kind() == webrtc.RTPCodecTypeVideo {
						_ = c.media.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: uint32(track.SSRC())}})
					}
				}
			}
			c.report("connected")
		case signal := <-c.signals:
			if err := c.client.HandleSignalingData(c.ctx, signal); err != nil {
				phase = "signaling_failed"
				return
			}
		}
	}
}

func (m *Manager) activeOutgoing() *outgoingCall {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.outgoing
}

func (m *Manager) onPhoneCall(ctx context.Context, _ tg.Entities, u *tg.UpdatePhoneCall) error {
	c := m.activeOutgoing()
	if c == nil || c.ctx.Err() != nil {
		return nil
	}
	input := c.input.Load()
	if input == nil {
		return nil
	}
	switch p := u.PhoneCall.(type) {
	case *tg.PhoneCallAccepted:
		if p.ID == input.ID && p.ParticipantID == c.user.UserID {
			return c.client.Handle(ctx, u)
		}
	case *tg.PhoneCallDiscarded:
		if p.ID == input.ID {
			c.remoteEnded.Store(true)
			c.stop()
		}
	}
	return nil
}

func (m *Manager) onCallSignal(_ context.Context, _ tg.Entities, u *tg.UpdatePhoneCallSignalingData) error {
	if u == nil || len(u.Data) > calls.MaxInboundSignalBytes {
		return nil
	}
	c := m.activeOutgoing()
	if c == nil || c.ctx.Err() != nil {
		return nil
	}
	if input := c.input.Load(); input != nil && input.ID == u.PhoneCallID {
		// An update can share a larger decoder buffer. Queue only the packet
		// and keep it independent of later reuse of the update.
		packet := &tg.UpdatePhoneCallSignalingData{PhoneCallID: u.PhoneCallID, Data: make([]byte, len(u.Data))}
		copy(packet.Data, u.Data)
		select {
		case c.signals <- packet:
		default:
			c.stop() // Keep the update dispatcher responsive on overflow.
		}
	}
	return nil
}
