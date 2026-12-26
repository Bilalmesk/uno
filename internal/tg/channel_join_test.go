package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

func TestPublicChannelJoinPendingIsExactAndNotReplayed(t *testing.T) {
	m := dialogPageManager(t)
	m.runContext = t.Context()
	m.state, m.self = StateReady, &Self{ID: 2}
	for _, id := range []int64{51, 52} {
		if err := m.st.UpsertPeer(store.Peer{Key: fmt.Sprintf("channel:%d", id), Kind: store.KindChannel, ID: id, AccessHash: id + 100, Title: "Fixture channel"}); err != nil {
			t.Fatal(err)
		}
	}
	var calls, refreshes int
	var replyErr error = fmt.Errorf("wrapped service response: %w", tgerr.New(400, "INVITE_REQUEST_SENT"))
	var reply tg.MessagesChatInviteJoinResultClass
	var duringRPC, duringRefresh func()
	original := telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				if _, ok := in.(*tg.ChannelsGetParticipantRequest); ok {
					out.(*tg.ChannelsChannelParticipant).Participant = &tg.ChannelParticipantSelf{UserID: 3}
					return nil
				}
				req, ok := in.(*tg.ChannelsJoinChannelRequest)
				if !ok {
					refreshes++
					if duringRefresh != nil {
						f := duringRefresh
						duringRefresh = nil
						f()
					}
					return errors.New("fixture blocked dialog refresh")
				}
				calls++
				channel, ok := req.Channel.(*tg.InputChannel)
				if !ok || (channel.ChannelID != 51 && channel.ChannelID != 52) || channel.AccessHash != channel.ChannelID+100 || req.ForNews {
					t.Fatalf("wrong peer or mode: %+v", req)
				}
				if duringRPC != nil {
					duringRPC()
				}
				if replyErr == nil {
					out.(*tg.MessagesChatInviteJoinResultBox).ChatInviteJoinResult = reply
				}
				return replyErr
			}
		}),
	}})
	m.client = original
	// The concurrent attempt must not reach Telegram even before the pending
	// reply arrives. The same preview remains pending across subsequent calls.
	duringRPC = func() {
		if status, err := m.JoinChannel(t.Context(), "channel:51"); status != "" || err == nil {
			t.Fatalf("an in-flight action was not refused: %q %v", status, err)
		}
	}
	for i := 0; i < 2; i++ {
		status, err := m.JoinChannel(t.Context(), "channel:51")
		if status != channelJoinPending || err != nil || calls != 1 || refreshes != 0 ||
			!m.ChannelJoinPending("channel:51") || m.ChannelJoinPending("channel:52") {
			t.Fatalf("wrong pending outcome %q %v, %d joins, %d refreshes", status, err, calls, refreshes)
		}
	}
	duringRPC = nil
	for _, e := range []error{
		errors.New("INVITE_REQUEST_SENT"),
		tgerr.New(400, "INVITE_REQUEST_SENT_5"),
		tgerr.New(500, "INVITE_REQUEST_SENT"),
		tgerr.New(401, "CHANNEL_PRIVATE"),
	} {
		replyErr = e
		if status, err := m.JoinChannel(t.Context(), "channel:52"); status != "" || err == nil || m.ChannelJoinPending("channel:52") {
			t.Fatalf("non-exact reply reported pending: %q %v (%v)", status, err, e)
		}
	}
	replyErr = nil
	reply = &tg.MessagesChatInviteJoinResultWebView{QueryID: 12}
	if status, err := m.JoinChannel(t.Context(), "channel:52"); status != "" || err == nil || refreshes != 0 {
		t.Fatalf("unsupported Telegram WebView reported membership: %q %v, refreshes %d", status, err, refreshes)
	}
	m.self = &Self{ID: 3}
	if m.ChannelJoinPending("channel:51") {
		t.Fatal("another account inherited the former account’s pending request")
	}
	reply = &tg.MessagesChatInviteJoinResultOk{Updates: &tg.UpdatesTooLong{}}
	duringRefresh = func() {
		if status, err := m.JoinChannel(t.Context(), "channel:51"); status != "" || err == nil {
			t.Errorf("duplicate Join was allowed while refreshing confirmed dialogs: %q %v", status, err)
		}
	}
	status, err := m.JoinChannel(t.Context(), "channel:51")
	m.background.Wait()
	if status != channelJoined || err != nil ||
		m.ChannelJoinPending("channel:51") || refreshes == 0 || calls != 7 {
		t.Fatalf("confirmed membership not distinguished: %q %v, %d joins, %d refreshes", status, err, calls, refreshes)
	}

	// A late reply from a retired connection cannot seed the active account.
	replyErr = tgerr.New(400, "INVITE_REQUEST_SENT")
	duringRPC = func() { m.client = nil }
	if status, err := m.JoinChannel(t.Context(), "channel:52"); status != "" || err == nil ||
		m.ChannelJoinPending("channel:52") {
		t.Fatalf("late retired-session result was used: %q %v", status, err)
	}
	m.client = original

	// A switch installs a new client rather than clearing the old one, which is
	// the shape a real account switch produces, so the guard has to notice a
	// different object and not only its absence.
	replyErr = tgerr.New(400, "INVITE_REQUEST_SENT")
	replaced := telegram.NewClient(2, "unused", telegram.Options{})
	duringRPC = func() { m.client = replaced }
	if status, err := m.JoinChannel(t.Context(), "channel:52"); status != "" || err == nil ||
		m.ChannelJoinPending("channel:52") {
		t.Fatalf("a reply from a replaced client was used: %q %v", status, err)
	}
	// Put the fixture's client back: the next case must start from a connection
	// that answers through this fixture, not from the unused client a switch
	// left behind, or its join would wait on a session that never exists.
	m.client = original

	// And the connection leaving the ready state during the RPC is the same
	// fact seen from the other side.
	replyErr = tgerr.New(400, "INVITE_REQUEST_SENT")
	duringRPC = func() { m.state = StateConnecting }
	if status, err := m.JoinChannel(t.Context(), "channel:52"); status != "" || err == nil ||
		m.ChannelJoinPending("channel:52") {
		t.Fatalf("a reply landing after the state left ready was used: %q %v", status, err)
	}
	m.state = StateReady
}

// An admin queue event describes requests by other people, not this join.
func TestPublicChannelJoinEvidence(t *testing.T) {
	for _, tc := range []struct {
		name        string
		joinError   error
		adminPeer   int64
		participant tg.ChannelParticipantClass
		want        ChannelJoinStatus
		reason      string
	}{
		{"unrelated queue", nil, 70, &tg.ChannelParticipantSelf{UserID: 2}, channelJoined, ""},
		{"own channel queue", nil, 61, &tg.ChannelParticipant{UserID: 2}, channelJoined, ""},
		// The case the two signals exist for: the join was accepted, the answer
		// names this channel's admin queue, and the account is not in the
		// channel yet. That is a request waiting for approval, and calling it
		// unconfirmed would tell a person their request went nowhere.
		{"own queue, not yet a member", nil, 61, &tg.ChannelParticipantLeft{}, channelJoinPending, ""},
		{"own queue, another identity", nil, 61, &tg.ChannelParticipantSelf{UserID: 3}, channelJoinPending, ""},
		{"missing proof", nil, 70, nil, "", "Could not confirm membership. Reopen this channel to check."},
		{"own queue, unreadable proof", nil, 61, nil, "", "Could not confirm membership. Reopen this channel to check."},
		{"typed pending", tgerr.New(400, "INVITE_REQUEST_SENT"), 0, nil, channelJoinPending, ""},
		{"limit", fmt.Errorf("wrapped: %w", tgerr.New(400, "CHANNELS_TOO_MUCH")), 0, nil, "", "You have reached your Telegram channel limit. Leave another chat first."},
		{"blocked", tgerr.New(400, "USER_BANNED_IN_CHANNEL"), 0, nil, "", "Telegram has restricted this account in this channel."},
		{"temporary", tgerr.New(500, "INTERNAL"), 0, nil, "", "Could not join this channel. Try again."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := dialogPageManager(t)
			m.runContext = t.Context()
			m.state, m.self = StateReady, &Self{ID: 2}
			const key = "channel:61"
			if err := m.st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 61, AccessHash: 161, Title: "Approval only"}); err != nil {
				t.Fatal(err)
			}
			var joins, checks, refreshes int
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						switch req := in.(type) {
						case *tg.ChannelsJoinChannelRequest:
							joins++
							if joins > 1 {
								t.Fatal("duplicate join")
							}
							if tc.joinError != nil {
								return tc.joinError
							}
							out.(*tg.MessagesChatInviteJoinResultBox).ChatInviteJoinResult = &tg.MessagesChatInviteJoinResultOk{
								Updates: &tg.Updates{Updates: []tg.UpdateClass{&tg.UpdatePendingJoinRequests{Peer: &tg.PeerChannel{ChannelID: tc.adminPeer}, RequestsPending: 1}}},
							}
							return nil
						case *tg.ChannelsGetParticipantRequest:
							checks++
							c, ok := req.Channel.(*tg.InputChannel)
							if !ok || c.ChannelID != 61 || c.AccessHash != 161 {
								t.Fatal("incorrect channel")
							}
							if _, ok := req.Participant.(*tg.InputPeerSelf); !ok {
								t.Fatal("not a self check")
							}
							// A competing live read cannot release an in-flight reservation.
							m.settleChannelJoinPending(key)
							if _, err := m.JoinChannel(t.Context(), key); err == nil {
								t.Fatal("replayed while verifying")
							}
							if tc.participant == nil {
								return errors.New("no reply")
							}
							out.(*tg.ChannelsChannelParticipant).Participant = tc.participant
							return nil
						default:
							refreshes++
							return errors.New("fixture blocked dialog refresh")
						}
					}
				}),
			}})
			status, err := m.JoinChannel(t.Context(), key)
			m.background.Wait()
			if status != tc.want || tc.reason != "" && (err == nil || err.Error() != tc.reason) || tc.reason == "" && err != nil {
				t.Fatalf("got %q, %v; want %q, %q", status, err, tc.want, tc.reason)
			}
			if joins != 1 || (tc.joinError == nil && checks != 1) || (tc.joinError != nil && checks != 0) || (refreshes > 0) != (tc.want == channelJoined) {
				t.Fatalf("%d joins, %d checks, %d refreshes", joins, checks, refreshes)
			}
			if tc.joinError == nil && tc.want == "" {
				if again, retryErr := m.JoinChannel(t.Context(), key); again != "" || retryErr != ErrJoinUnconfirmed || joins != 1 || checks != 1 {
					t.Fatal("unverified success repeated a join")
				}
				if pending, unresolved := m.ChannelJoinPreview(key); pending || !unresolved {
					t.Fatal("unverified success lost on reopen")
				}
				m.settleChannelJoinPending(key)
				if pending, unresolved := m.ChannelJoinPreview(key); pending || unresolved {
					t.Fatal("verified membership did not settle the unverified result")
				}
			}
			if m.ChannelJoinPending(key) != (tc.want == channelJoinPending) {
				t.Fatal("wrong pending state")
			}
			if tc.want == channelJoinPending {
				if next, err := m.JoinChannel(t.Context(), key); next != channelJoinPending || err != nil || joins != 1 {
					t.Fatal("pending request was not retained")
				}
				m.settleChannelJoinPending(key)
				if m.ChannelJoinPending(key) {
					t.Fatal("a verified membership read did not settle pending")
				}
			}
		})
	}
}
