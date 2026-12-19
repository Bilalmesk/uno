package tg

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type historyWireFunc func(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error)

func (f historyWireFunc) MessagesGetHistory(ctx context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	return f(ctx, req)
}

func TestHistoryPageUsesExactWireBoundaryWithoutShowingPlaceholders(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:9"
	peer := &tg.PeerChannel{ChannelID: 9}
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 9, AccessHash: 44}); err != nil {
		t.Fatal(err)
	}
	for _, row := range []store.Message{
		{PeerKey: key, MsgID: 7, Text: "sparse cached row"},
		{PeerKey: key, MsgID: 80, Text: "cached body for unavailable row"},
		{PeerKey: "channel:10", MsgID: 80, Text: "other channel same identifier"},
	} {
		if err := st.UpsertMessage(row); err != nil {
			t.Fatal(err)
		}
	}

	var offsets []int
	live := true
	fixture := historyWireFunc(func(_ context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
		ip, ok := req.Peer.(*tg.InputPeerChannel)
		if !ok || ip.ChannelID != 9 || ip.AccessHash != 44 || req.Limit != 3 {
			t.Fatalf("wrong history request: %#v", req)
		}
		offsets = append(offsets, req.OffsetID)
		var wire []tg.MessageClass
		switch req.OffsetID {
		case 0:
			wire = []tg.MessageClass{
				&tg.Message{ID: 101, PeerID: peer, Message: "new"},
				&tg.MessageEmpty{ID: 80, PeerID: peer},
				&tg.MessageEmpty{ID: 79},
			}
		case 79:
			wire = []tg.MessageClass{
				&tg.MessageEmpty{ID: 78},
				&tg.MessageEmpty{ID: 76, PeerID: peer},
				&tg.Message{ID: 2, PeerID: &tg.PeerChannel{ChannelID: 10}, Message: "wrong channel"},
			}
		case 76:
			wire = []tg.MessageClass{
				&tg.MessageService{ID: 70, PeerID: peer, Action: &tg.MessageActionPinMessage{}},
				&tg.Message{ID: 69, PeerID: peer, Message: "older recovered"},
			}
		case 69:
			// A nonempty but non-advancing page is a retryable failure.
			wire = []tg.MessageClass{&tg.MessageEmpty{ID: 69}, &tg.MessageEmpty{ID: 72}}
		case 68:
			// Empty is a successful, explicit end rather than a bad page.
		case 67:
			live = false
			wire = []tg.MessageClass{&tg.Message{ID: 60, PeerID: peer, Message: "retired account page"}}
		}
		return &tg.MessagesChannelMessages{Messages: wire, Count: 100}, nil
	})
	read := func(before int) (MessagePage, error) {
		return m.readMessagePage(t.Context(), fixture, key, before, 3, func() bool { return live })
	}
	check := func(before, next int, want ...int) {
		t.Helper()
		page, err := read(before)
		var got []int
		for _, row := range page.Messages {
			if row.PeerKey != key {
				t.Fatalf("wrong result peer %q", row.PeerKey)
			}
			got = append(got, row.MsgID)
		}
		if err != nil || page.NextBefore != next || !reflect.DeepEqual(got, want) {
			t.Fatalf("request before %d got ids %v and next %d err %v; want %v, %d", before, got, page.NextBefore, err, want, next)
		}
	}
	check(0, 79, 101)
	check(79, 76)
	check(76, 69, 69, 70)
	if page, err := read(69); err == nil || len(page.Messages) != 0 {
		t.Fatalf("duplicate or nonadvancing page was accepted: %+v %v", page, err)
	}
	check(68, 0, 7)
	if page, err := read(67); !errors.Is(err, errStaleLinkRead) || len(page.Messages) != 0 {
		t.Fatalf("retired account page was published: %+v %v", page, err)
	}
	for _, id := range []int{2, 60, 76, 78, 79} {
		if _, err := st.GetMessage(key, id); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("placeholder, out-of-scope, or retired row %d got cached: %v", id, err)
		}
	}
	if row, err := st.GetMessage("channel:10", 80); err != nil || row.Text != "other channel same identifier" {
		t.Fatalf("same ID in a different channel was altered: %+v, %v", row, err)
	}
	if want := []int{0, 79, 76, 69, 68, 67}; !reflect.DeepEqual(offsets, want) {
		t.Fatalf("RPC offsets %v want %v", offsets, want)
	}
}
