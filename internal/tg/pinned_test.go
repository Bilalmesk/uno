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
	m.pinSource = func(context.Context, string) (int, bool) { return 0, true }
	if err := m.handleRawUpdates(t.Context(), update(false, 40, 80)); err != nil {
		t.Fatal(err)
	}
	check(0)
}

func TestSavedMessagesPinUpdateRemainsLocal(t *testing.T) {
	m, st := keepManager(t)
	d := tg.NewUpdateDispatcher()
	m.dispatcher = &d
	m.bindPinnedMessages()
	m.self = &Self{ID: 8}
	m.pinSource = func(context.Context, string) (int, bool) {
		t.Fatal("Saved Messages must not run the private-peer lookup")
		return 0, false
	}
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

func TestUnpinLookupPublishesOnlyAnAuthoritativeCurrentResult(t *testing.T) {
	for _, tc := range []struct {
		name   string
		known  bool
		answer int
		change string
		want   int
		events []int
	}{
		{name: "unknown", want: 80},
		{name: "confirmed empty", known: true, want: 0, events: []int{0}},
		{name: "replacement", known: true, answer: 40, want: 40, events: []int{40}},
		{name: "newer pin", known: true, answer: 40, change: "newer", want: 91, events: []int{91}},
		{name: "same id pinned again", known: true, answer: 40, change: "same", want: 80, events: []int{80}},
		{name: "newer cached pin", known: true, change: "cache", want: 91},
		{name: "retired account", known: true, answer: 40, change: "retire", want: 80},
		{name: "canceled dispatch", known: true, answer: 40, change: "cancel", want: 80},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const key = "channel:7"
			m, st := keepManager(t)
			if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 92, PinnedMessage: 80}); err != nil {
				t.Fatal(err)
			}
			events, unsubscribe := m.hub.Subscribe()
			defer unsubscribe()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			m.pinSource = func(askCtx context.Context, k string) (int, bool) {
				if _, hasDeadline := askCtx.Deadline(); !hasDeadline || k != key {
					t.Fatalf("lookup deadline=%v key=%s", hasDeadline, k)
				}
				rows, err := st.Dialogs()
				if err != nil || len(rows) != 1 || rows[0].PinnedMessage != 80 {
					t.Fatalf("banner changed before lookup: %+v, %v", rows, err)
				}
				switch tc.change {
				case "newer", "same":
					id := 91
					if tc.change == "same" {
						id = 80
					}
					if err := m.applyPinUpdate(ctx, key, true, []int{id}); err != nil {
						t.Fatal(err)
					}
				case "cache":
					if err := st.SetDialogPinnedMessage(key, 91); err != nil {
						t.Fatal(err)
					}
				case "retire":
					m.mu.Lock()
					m.self = &Self{ID: 42}
					m.mu.Unlock()
				case "cancel":
					cancel()
				}
				return tc.answer, tc.known
			}
			if err := m.applyPinUpdate(ctx, key, false, []int{80}); err != nil {
				t.Fatal(err)
			}
			rows, err := st.Dialogs()
			if err != nil || len(rows) != 1 || rows[0].PinnedMessage != tc.want {
				t.Fatalf("want banner %d, got %+v, %v", tc.want, rows, err)
			}
			for _, want := range tc.events {
				select {
				case ev := <-events:
					data, ok := ev.Data.(map[string]any)
					if ev.Type != "dialog_meta" || !ok || data["peer_key"] != key || data["pinned_message"] != want {
						t.Fatalf("want exact pin event %d, got %+v", want, ev)
					}
				default:
					t.Fatalf("missing pin event for %d", want)
				}
			}
			select {
			case ev := <-events:
				t.Fatalf("unexpected pin event: %+v", ev)
			default:
			}
		})
	}
}

type userPinFixture func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)

func (f userPinFixture) UsersGetFullUser(ctx context.Context, peer tg.InputUserClass) (*tg.UsersUserFull, error) {
	return f(ctx, peer)
}

func TestPrivateUnpinUsesExactFullUser(t *testing.T) {
	for _, tc := range []struct {
		name         string
		returned     int64
		answer, want int
		canceled     bool
		rpcErr       error
		publish      bool
	}{
		{name: "remaining", returned: 8, answer: 40, want: 40, publish: true},
		{name: "confirmed empty", returned: 8, want: 0, publish: true},
		{name: "other user", returned: 9, answer: 40, want: 80},
		{name: "malformed pin", returned: 8, answer: -1, want: 80},
		{name: "offline", rpcErr: errors.New("offline"), want: 80},
		{name: "canceled", returned: 8, answer: 40, want: 80, canceled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, st := keepManager(t)
			d := tg.NewUpdateDispatcher()
			m.dispatcher = &d
			m.bindPinnedMessages()
			const key = "user:8"
			m.self = &Self{ID: 9}
			if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 92, PinnedMessage: 80}); err != nil {
				t.Fatal(err)
			}
			events, unsubscribe := m.hub.Subscribe()
			defer unsubscribe()
			rpcCalls := 0
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			m.pinSource = func(lookup context.Context, peer string) (int, bool) {
				if peer != key {
					t.Fatalf("queried peer %s, want %s", peer, key)
				}
				return pinnedFromUser(lookup, userPinFixture(func(c context.Context, user tg.InputUserClass) (*tg.UsersUserFull, error) {
					rpcCalls++
					u, ok := user.(*tg.InputUser)
					if _, hasDeadline := c.Deadline(); !hasDeadline || !ok || u.UserID != 8 || u.AccessHash != 1234 {
						t.Fatalf("unbounded or incorrect private pin read: %+v", user)
					}
					if tc.canceled {
						cancel()
					}
					if tc.rpcErr != nil {
						return nil, tc.rpcErr
					}
					return &tg.UsersUserFull{FullUser: tg.UserFull{ID: tc.returned, PinnedMsgID: tc.answer}}, nil
				}), &tg.InputPeerUser{UserID: 8, AccessHash: 1234})
			}
			if err := m.handleRawUpdates(ctx, &tg.Updates{Updates: []tg.UpdateClass{
				&tg.UpdatePinnedMessages{Peer: &tg.PeerUser{UserID: 8}, Pinned: false, Messages: []int{80}},
			}}); err != nil {
				t.Fatal(err)
			}
			if rpcCalls != 1 {
				t.Fatalf("want 1 private full-user read, got %d", rpcCalls)
			}
			rows, err := st.Dialogs()
			if err != nil || len(rows) != 1 || rows[0].PinnedMessage != tc.want {
				t.Fatalf("want private pin %d, got %+v, %v", tc.want, rows, err)
			}
			select {
			case ev := <-events:
				data, ok := ev.Data.(map[string]any)
				if !tc.publish || !ok || ev.Type != "dialog_meta" || data["peer_key"] != key || data["pinned_message"] != tc.want {
					t.Fatalf("unexpected dialog event: %+v", ev)
				}
			default:
				if tc.publish {
					t.Fatal("missing dialog event")
				}
			}
		})
	}
}

func TestPrivatePinReadRefusesMissingAccessHash(t *testing.T) {
	id, known := pinnedFromUser(t.Context(), userPinFixture(func(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) {
		t.Fatal("no access hash; do not call the network")
		return nil, nil
	}), &tg.InputPeerUser{UserID: 8})
	if known || id != 0 {
		t.Fatalf("unresolved peer reported authoritative pin: %d, %v", id, known)
	}
}
