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
			t.Fatalf("duplicate Join was allowed while refreshing confirmed dialogs: %q %v", status, err)
		}
	}
	if status, err := m.JoinChannel(t.Context(), "channel:51"); status != channelJoined || err != nil ||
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

// A channel that only admits people an admin approves answers a join with a
// pending-join update rather than an error, and that update is the only signal
// that the join has not taken effect. Reading it is what keeps the window from
// saying the account is in when it is only waiting.
func TestJoinChannelReadsAPendingUpdateAsPending(t *testing.T) {
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:61", Kind: store.KindChannel, ID: 61, AccessHash: 161, Title: "Approval only"}); err != nil {
		t.Fatal(err)
	}
	var calls, refreshes int
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				if _, ok := in.(*tg.ChannelsJoinChannelRequest); !ok {
					refreshes++
					return errors.New("fixture blocked dialog refresh")
				}
				calls++
				out.(*tg.MessagesChatInviteJoinResultBox).ChatInviteJoinResult = &tg.MessagesChatInviteJoinResultOk{
					Updates: &tg.Updates{Updates: []tg.UpdateClass{
						&tg.UpdatePendingJoinRequests{Peer: &tg.PeerChannel{ChannelID: 61}, RequestsPending: 1},
					}},
				}
				return nil
			}
		}),
	}})
	status, err := m.JoinChannel(t.Context(), "channel:61")
	if status != channelJoinPending || err != nil {
		t.Fatalf("a pending-join update was not read as pending: %q %v", status, err)
	}
	if calls != 1 || refreshes != 0 {
		t.Fatalf("a pending request refreshed dialogs or asked twice: %d calls, %d refreshes", calls, refreshes)
	}
	if !m.ChannelJoinPending("channel:61") {
		t.Fatal("the request was not remembered for this run")
	}
	// A re-read that shows the account is in the channel settles the request.
	m.settleChannelJoinPending("channel:61")
	if m.ChannelJoinPending("channel:61") {
		t.Fatal("a request the server settled stayed reserved")
	}
}
