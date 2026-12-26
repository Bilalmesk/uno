package tg

import (
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestReplySourceOrdinaryDeletionOwnership(t *testing.T) {
	for _, lane := range []struct {
		name, key string
		channel   int64
		peer      wire.PeerClass
	}{
		{"channel", "channel:30", 30, &wire.PeerChannel{ChannelID: 30}},
		{"common", "user:2", 0, &wire.PeerUser{UserID: 2}},
	} {
		for _, policy := range []struct {
			name         string
			keep, cached bool
		}{
			{"nonkeep-cached", false, true},
			{"nonkeep-absent", false, false},
			{"keep-cached", true, true},
			{"keep-absent", true, false},
		} {
			t.Run(lane.name+"/"+policy.name, func(t *testing.T) {
				m := replyManager(t)
				if policy.keep {
					if err := m.SetKeep(t.Context(), KeepSettings{KeepDeleted: true}); err != nil {
						t.Fatal(err)
					}
				}
				const id = 40
				const stale = "DUMMY-OLD-ORDINARY"
				const retained = "DUMMY-LOCAL-RETAINED"
				epoch := m.st.CollectRefillEpoch()
				if lane.channel == 0 {
					if err := m.st.UpsertMessage(store.Message{PeerKey: "channel:30", MsgID: id, TS: 1000, Text: "DUMMY-OTHER-CHANNEL"}); err != nil {
						t.Fatal(err)
					}
				}
				api := &replyOwnershipRPC{reply: &wire.MessagesChannelMessages{Messages: []wire.MessageClass{&wire.Message{
					ID: id, PeerID: lane.peer, FromID: &wire.PeerUser{UserID: 2}, Date: 1000, Message: stale,
				}}}}
				api.onRead = func() {
					if policy.cached {
						if err := m.st.UpsertMessage(store.Message{PeerKey: lane.key, MsgID: id, SenderKey: "user:2", TS: 1000, Text: retained}); err != nil {
							t.Fatal(err)
						}
					}
					if err := m.onAnyDeleteMessages(t.Context(), wire.Entities{}, lane.channel, []int{id}); err != nil {
						t.Fatal(err)
					}
					got, err := m.st.GetMessage(lane.key, id)
					if policy.keep && policy.cached {
						if err != nil || !got.Deleted {
							t.Fatalf("intentional kept row not retained: %v %v", got, err)
						}
					} else if err == nil {
						t.Fatalf("expected absent/deleted row before held response: %+v", got)
					}
				}
				preview, err := m.replySource(t.Context(), api, live(), lane.key, id)
				row, rowErr := m.st.GetMessage(lane.key, id)
				again, againErr := m.ReplySource(t.Context(), lane.key, id)
				quotes, pageErr := m.st.FillReplyPreviews(t.Context(), lane.key, []store.Message{{PeerKey: lane.key, MsgID: 41, ReplyTo: id}})
				if pageErr != nil {
					t.Fatal(pageErr)
				}
				if policy.keep && policy.cached {
					if err != nil || preview.Text != retained || rowErr != nil || !row.Deleted || row.Text != retained ||
						againErr != nil || again.Text != retained || quotes[id].Text != retained {
						t.Fatalf("canonical retained row changed: immediate=%+v %v row=%+v %v cached=%+v %v page=%+v", preview, err, row, rowErr, again, againErr, quotes)
					}
				} else {
					if !errors.Is(err, ErrReplySourceGone) || preview.Text != "" || rowErr == nil || againErr == nil || again.Text != "" {
						t.Fatalf("ordinary non-kept source resurrected: immediate=%+v %v row=%+v %v cached=%+v %v", preview, err, row, rowErr, again, againErr)
					}
					if _, exists := quotes[id]; exists {
						t.Fatalf("removed source remains in page preview: %+v", quotes)
					}
				}
				if lane.channel == 0 {
					other, err := m.st.GetMessage("channel:30", id)
					if err != nil || other.Text != "DUMMY-OTHER-CHANNEL" {
						t.Fatalf("independent channel changed: %+v %v", other, err)
					}
				}
				if m.st.CollectRefillEpoch() != epoch {
					t.Fatal("ordinary deletion changed the general timer epoch")
				}
				t.Logf("lane=%s policy=%s epoch=%d->%d immediate=%q err=%v persisted=%t deleted=%t cached=%q page=%q", lane.name, policy.name, epoch, m.st.CollectRefillEpoch(), preview.Text, err, rowErr == nil, row.Deleted, again.Text, quotes[id].Text)
			})
		}
	}
}

func TestReplySourceOwnershipCleanupAfterRPCExit(t *testing.T) {
	m := replyManager(t)
	for i := 0; i < 72; i++ {
		api := &fakeReplySource{reply: &wire.MessagesMessages{}}
		if _, err := m.replySource(t.Context(), api, live(), "channel:30", 40); !errors.Is(err, ErrReplySourceGone) {
			t.Fatalf("empty exit %d: %v", i, err)
		}
		api.err = errors.New("synthetic temporary failure")
		if _, err := m.replySource(t.Context(), api, live(), "channel:30", 40); err == nil || errors.Is(err, store.ErrReplyReadBusy) {
			t.Fatalf("failed exit %d: %v", i, err)
		}
	}
	// Admission is available immediately after success and retired exits too.
	for i := 0; i < 72; i++ {
		active := true
		api := &replyOwnershipRPC{onRead: func() { active = false }, reply: &wire.MessagesMessages{}}
		if _, err := m.replySource(t.Context(), api, func() bool { return active }, "channel:30", 40); !errors.Is(err, ErrReplySourceOffline) {
			t.Fatalf("retired exit %d: %v", i, err)
		}
	}
	api := &fakeReplySource{reply: &wire.MessagesChannelMessages{Messages: []wire.MessageClass{&wire.Message{
		ID: 40, PeerID: &wire.PeerChannel{ChannelID: 30}, Date: 1000, Message: "DUMMY-FRESH",
	}}}}
	for i := 0; i < 72; i++ {
		if p, err := m.replySource(t.Context(), api, live(), "channel:30", 40); err != nil || p.Text != "DUMMY-FRESH" {
			t.Fatalf("successful exit %d: %+v %v", i, p, err)
		}
	}
}
