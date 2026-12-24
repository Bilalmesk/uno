package tg

import (
	"context"
	"testing"

	dialogquery "github.com/gotd/td/telegram/query/dialogs"
	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func TestSyncDialogPageRetainsLiveReadAndArrivalProof(t *testing.T) {
	m := dialogPageManager(t)
	const peer, other = "channel:720", "channel:721"
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: peer, TopMessage: 11, ReadInbox: 7, Unread: 4, UnreadMentions: 1, OrderTS: 30}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	query := dialogquery.QueryFunc(func(ctx context.Context, _ dialogquery.Request) (tg.MessagesDialogsClass, error) {
		calls++
		// The actual sync callback is in-flight. Return an old page only after
		// the local read receipt and the subsequent live arrival modify the row.
		ok, err := m.st.ConfirmReadThrough(ctx, peer, 11)
		if err != nil || !ok {
			t.Fatalf("confirm read while RPC in flight: %v %v", ok, err)
		}
		if err := m.st.TouchDialogMention(peer, 12, 40, 1, 1); err != nil {
			t.Fatal(err)
		}
		p := &tg.PeerChannel{ChannelID: 720}
		q := &tg.PeerChannel{ChannelID: 721}
		return &tg.MessagesDialogs{
			Dialogs: []tg.DialogClass{
				&tg.Dialog{Peer: p, TopMessage: 9, ReadInboxMaxID: 7, UnreadCount: 2, UnreadMentionsCount: 1},
				&tg.Dialog{Peer: q, TopMessage: 4, ReadInboxMaxID: 1, UnreadCount: 3},
			},
			Messages: []tg.MessageClass{
				&tg.Message{ID: 9, PeerID: p, Date: 20, Message: "older preview"},
				&tg.Message{ID: 4, PeerID: q, Date: 15, Message: "other preview"},
			},
			Chats: []tg.ChatClass{
				&tg.Channel{ID: 720, AccessHash: 2720, Title: "Owned synthetic channel"},
				&tg.Channel{ID: 721, AccessHash: 2721, Title: "Other synthetic channel"},
			},
		}, nil
	})
	if err := m.syncDialogPages(t.Context(), query); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatalf("unexpected query count %d", calls)
	}
	rows, err := m.st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	got := make(map[string]store.Dialog)
	for _, d := range rows {
		got[d.PeerKey] = d
	}
	if d := got[peer]; d.TopMessage != 12 || d.OrderTS != 40 || d.ReadInbox != 11 || d.Unread != 1 || d.UnreadMentions != 1 {
		t.Fatalf("real sync callback rewound live dialog: %+v", d)
	}
	if d := got[other]; d.TopMessage != 4 || d.Unread != 3 {
		t.Fatalf("same old page lost independent peer: %+v", d)
	}
}
