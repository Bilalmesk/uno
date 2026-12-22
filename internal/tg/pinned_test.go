package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type pinFixture func(*tg.MessagesUpdatePinnedMessageRequest) tg.UpdatesClass

func (f pinFixture) MessagesUpdatePinnedMessage(_ context.Context, req *tg.MessagesUpdatePinnedMessageRequest) (tg.UpdatesClass, error) {
	return f(req), nil
}

func TestPinRPCAndChannelUpdates(t *testing.T) {
	m, st := keepManager(t)
	d := tg.NewUpdateDispatcher()
	m.dispatcher = &d
	m.bindPinnedMessages()
	const key = "channel:7"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 7, AccessHash: 42}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 90}); err != nil {
		t.Fatal(err)
	}
	check := func(want int) {
		t.Helper()
		rows, err := st.Dialogs()
		if err != nil || len(rows) != 1 || rows[0].PinnedMessage != want {
			t.Fatalf("want pin %d, got %+v, %v", want, rows, err)
		}
	}
	update := func(pin bool, ids ...int) tg.UpdatesClass {
		return &tg.Updates{Updates: []tg.UpdateClass{
			&tg.UpdatePinnedChannelMessages{ChannelID: 7, Pinned: pin, Messages: ids},
		}}
	}
	live := true
	current := func() bool { return live }
	rpc := pinFixture(func(req *tg.MessagesUpdatePinnedMessageRequest) tg.UpdatesClass {
		peer, ok := req.Peer.(*tg.InputPeerChannel)
		if !ok || peer.ChannelID != 7 || req.ID != 80 || req.Unpin {
			t.Fatalf("wrong request: %+v", req)
		}
		return update(true, 80)
	})
	if err := m.pinMessage(t.Context(), rpc, current, key, 80, true); err != nil {
		t.Fatal(err)
	}
	check(80)
	if err := m.handleRawUpdates(t.Context(), update(false, 40)); err != nil {
		t.Fatal(err)
	}
	check(80)
	late := pinFixture(func(*tg.MessagesUpdatePinnedMessageRequest) tg.UpdatesClass {
		live = false
		return update(false, 80)
	})
	if err := m.pinMessage(t.Context(), late, current, key, 80, false); !errors.Is(err, ErrMessageActionUnconfirmed) {
		t.Fatalf("retired result: %v", err)
	}
	check(80)
	if err := m.handleRawUpdates(t.Context(), update(false, 40, 80)); err != nil {
		t.Fatal(err)
	}
	check(0)
}

func TestPrivatePinUpdate(t *testing.T) {
	m, st := keepManager(t)
	d := tg.NewUpdateDispatcher()
	m.dispatcher = &d
	m.bindPinnedMessages()
	if err := st.UpsertDialog(store.Dialog{PeerKey: "user:8", TopMessage: 21}); err != nil {
		t.Fatal(err)
	}
	for _, pin := range []bool{true, false} {
		update := &tg.UpdatePinnedMessages{Peer: &tg.PeerUser{UserID: 8}, Pinned: pin, Messages: []int{21}}
		if err := m.handleRawUpdates(t.Context(), &tg.Updates{Updates: []tg.UpdateClass{update}}); err != nil {
			t.Fatal(err)
		}
		want := 0
		if pin {
			want = 21
		}
		rows, err := st.Dialogs()
		if err != nil || len(rows) != 1 || rows[0].PinnedMessage != want {
			t.Fatalf("want pin %d, got %+v, %v", want, rows, err)
		}
	}
}

// An unpin update names only what it removed. When the chat still pins
// something, the banner has to say so: clearing it would tell the conversation
// that nothing is pinned while a message still is.
func TestUnpinningOneOfTwoKeepsTheBanner(t *testing.T) {
	m, st := keepManager(t)
	d := tg.NewUpdateDispatcher()
	m.dispatcher = &d
	m.bindPinnedMessages()
	const key = "channel:7"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 7, AccessHash: 42}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 90}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogPinnedMessage(key, 80); err != nil {
		t.Fatal(err)
	}
	m.pinSource = func(context.Context, string) (int, bool) { return 40, true }
	if err := m.handleRawUpdates(t.Context(), &tg.Updates{Updates: []tg.UpdateClass{
		&tg.UpdatePinnedChannelMessages{ChannelID: 7, Pinned: false, Messages: []int{80}},
	}}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].PinnedMessage != 40 {
		t.Fatalf("want the message that is still pinned, 40, got %+v, %v", rows, err)
	}
}

func TestUnpinningTheLastMessageClearsTheBanner(t *testing.T) {
	m, st := keepManager(t)
	d := tg.NewUpdateDispatcher()
	m.dispatcher = &d
	m.bindPinnedMessages()
	const key = "channel:7"
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 7, AccessHash: 42}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 90}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDialogPinnedMessage(key, 80); err != nil {
		t.Fatal(err)
	}
	m.pinSource = func(context.Context, string) (int, bool) { return 0, true }
	if err := m.handleRawUpdates(t.Context(), &tg.Updates{Updates: []tg.UpdateClass{
		&tg.UpdatePinnedChannelMessages{ChannelID: 7, Pinned: false, Messages: []int{80}},
	}}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].PinnedMessage != 0 {
		t.Fatalf("want no pin left, got %+v, %v", rows, err)
	}
}
