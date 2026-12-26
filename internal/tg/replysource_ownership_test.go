package tg

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

type replyOwnershipRPC struct {
	onRead func()
	reply  wire.MessagesMessagesClass
}

func (f *replyOwnershipRPC) ChannelsGetMessages(_ context.Context, _ *wire.ChannelsGetMessagesRequest) (wire.MessagesMessagesClass, error) {
	f.onRead()
	return f.reply, nil
}

func (f *replyOwnershipRPC) MessagesGetMessages(_ context.Context, _ []wire.InputMessageClass) (wire.MessagesMessagesClass, error) {
	f.onRead()
	return f.reply, nil
}

func TestReplySourceOwnershipHeldRefill(t *testing.T) {
	const key = "channel:30"
	const id = 40
	const old = "DUMMY-OLD"
	for _, name := range []string{"hide", "edit", "timer-delete"} {
		t.Run(name, func(t *testing.T) {
			m := replyManager(t)
			orig := store.Message{PeerKey: key, MsgID: id, SenderKey: "user:2", TS: 1000, Text: old, AutoDelete: name == "timer-delete"}
			api := &replyOwnershipRPC{reply: &wire.MessagesChannelMessages{Messages: []wire.MessageClass{&wire.Message{
				ID: id, PeerID: &wire.PeerChannel{ChannelID: 30}, FromID: &wire.PeerUser{UserID: 2}, Date: 1000, Message: old,
			}}}}
			epoch := m.st.CollectRefillEpoch()
			api.onRead = func() {
				if err := m.st.UpsertMessage(orig); err != nil {
					t.Fatal(err)
				}
				switch name {
				case "hide":
					if ok, err := m.st.HideMessage(key, id, true); err != nil || !ok {
						t.Fatalf("hide %v %v", ok, err)
					}
				case "edit":
					orig.Text = "DUMMY-CURRENT"
					orig.EditTS = 2000
					if err := m.st.UpsertMessage(orig); err != nil {
						t.Fatal(err)
					}
				case "timer-delete":
					if err := m.st.DeleteMessage(key, id); err != nil {
						t.Fatal(err)
					}
					if m.st.CollectRefillEpoch() == epoch {
						t.Fatal("timer delete did not advance refill epoch")
					}
				}
			}
			p, err := m.replySource(t.Context(), api, live(), key, id)
			t.Logf("case %s preview=%+v err=%v epoch=%d now=%d", name, p, err, epoch, m.st.CollectRefillEpoch())
			switch name {
			case "hide":
				if !errors.Is(err, ErrReplySourceGone) {
					t.Fatalf("hidden should deny, got %v %v", p, err)
				}
			case "edit":
				if err != nil || p.Text != "DUMMY-CURRENT" {
					t.Fatalf("newer edit must win: %v %v", p, err)
				}
			case "timer-delete":
				if !errors.Is(err, ErrReplySourceGone) || p.Text != "" {
					t.Fatalf("timer removal should deny: %v %v", p, err)
				}
				if _, err := m.st.GetMessage(key, id); err == nil {
					t.Fatal("removed row resurrected")
				}
			}
		})
	}
}

func TestReplySourceOwnershipRetirementWhileRefillWaits(t *testing.T) {
	m := replyManager(t)
	const key = "channel:30"
	const id = 41
	var active atomic.Bool
	active.Store(true)
	var calls atomic.Int32
	passed := make(chan struct{})
	release := make(chan struct{})
	locked := make(chan struct{})
	drained := make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	epoch := m.st.CollectRefillEpoch()
	api := &replyOwnershipRPC{reply: &wire.MessagesChannelMessages{Messages: []wire.MessageClass{&wire.Message{
		ID: id, PeerID: &wire.PeerChannel{ChannelID: 30}, FromID: &wire.PeerUser{UserID: 2}, Date: 1000, Message: "DUMMY-HELD-OLD-SESSION",
	}}}}
	api.onRead = func() {
		go func() {
			defer close(drained)
			_, err := m.st.ApplyRefillIfCurrent(epoch, func(_ func(store.Message) error) error {
				close(locked)
				<-release
				return nil
			})
			if err != nil {
				t.Errorf("fixture barrier: %v", err)
			}
		}()
		<-locked
	}
	type result struct {
		p   store.ReplyPreview
		err error
	}
	done := make(chan result, 1)
	go func() {
		p, err := m.replySource(t.Context(), api, func() bool {
			ok := active.Load()
			if calls.Add(1) == 3 {
				close(passed)
			}
			return ok
		}, key, id)
		done <- result{p, err}
	}()
	<-passed // current passed the post-RPC check; actual refill mutex is held.
	active.Store(false)
	close(release)
	<-drained
	got := <-done
	t.Logf("retirement after post-RPC check while store barrier held: preview=%+v err=%v predicate_calls=%d", got.p, got.err, calls.Load())
	if !errors.Is(got.err, ErrReplySourceOffline) || got.p.Text != "" {
		t.Fatalf("retired reply was admitted: %+v %v", got.p, got.err)
	}
	if _, err := m.st.GetMessage(key, id); err == nil {
		t.Fatal("retired reply wrote a row")
	}
}
