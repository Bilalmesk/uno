package tg

import (
	"context"
	"errors"
	"testing"
	"time"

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

func awaitPinGateRefs(t *testing.T, m *Manager, key string, want int) {
	t.Helper()
	deadline := time.After(5 * time.Second)
	tick := time.NewTicker(time.Millisecond)
	defer tick.Stop()
	for {
		m.mu.Lock()
		g := m.pinGates[key]
		refs := 0
		if g != nil {
			refs = g.refs
		}
		m.mu.Unlock()
		if refs == want {
			return
		}
		select {
		case <-deadline:
			t.Fatalf("pin gate refs = %d, want %d", refs, want)
		case <-tick.C:
		}
	}
}

func awaitPinResult(t *testing.T, result <-chan error) {
	t.Helper()
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("pin commit did not return")
	}
}

func TestSameIDRepinInvalidatesLookupWaitingForCommitGate(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:7"
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 90, PinnedMessage: 80}); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	session := m.pinSession()
	ticket := new(int)
	m.mu.Lock()
	m.pinLookups = map[string]*int{key: ticket}
	m.mu.Unlock()
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	entered, release := make(chan struct{}), make(chan struct{})
	released := false
	defer func() {
		if !released {
			close(release)
		}
	}()
	repin := make(chan error, 1)
	go func() {
		repin <- m.withPinGate(key, func() error {
			close(entered)
			<-release
			return m.commitPositivePin(ctx, session, key, 80)
		})
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("re-pin did not take the gate")
	}
	old := make(chan error, 1)
	go func() {
		old <- m.finishPinLookup(ctx, session, key, ticket, 80, 40, true)
	}()
	awaitPinGateRefs(t, m, key, 2)
	// A lookup waiting behind the re-pin must not consume its ticket before it
	// reaches the gate. This is the precise same-ID overwrite window.
	m.mu.Lock()
	waiting := m.pinLookups[key] == ticket
	m.mu.Unlock()
	if !waiting {
		t.Fatal("old lookup validated before entering the commit gate")
	}
	close(release)
	released = true
	awaitPinResult(t, repin)
	awaitPinResult(t, old)
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].PinnedMessage != 80 {
		t.Fatalf("old result overwrote same-id re-pin: %+v %v", rows, err)
	}
	select {
	case ev := <-events:
		if ev.Type != "dialog_meta" || ev.Data.(map[string]any)["pinned_message"] != 80 {
			t.Fatalf("not the authoritative re-pin: %+v", ev)
		}
	default:
		t.Fatal("missing re-pin event")
	}
	select {
	case ev := <-events:
		t.Fatalf("stale lookup published: %+v", ev)
	default:
	}
}

func TestPinCommitsPublishInAdmissionOrderAndDoNotBlockOtherPeer(t *testing.T) {
	m, st := keepManager(t)
	const key, other = "channel:7", "channel:8"
	for _, k := range []string{key, other} {
		if err := st.UpsertDialog(store.Dialog{PeerKey: k, TopMessage: 100}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := t.Context()
	session := m.pinSession()
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	entered, release := make(chan struct{}), make(chan struct{})
	released := false
	defer func() {
		if !released {
			close(release)
		}
	}()
	first := make(chan error, 1)
	go func() {
		first <- m.withPinGate(key, func() error {
			close(entered)
			<-release
			return m.commitPositivePin(ctx, session, key, 80)
		})
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("first pin did not take gate")
	}
	second, third := make(chan error, 1), make(chan error, 1)
	go func() { second <- m.applyPinUpdate(ctx, key, true, []int{91}) }()
	awaitPinGateRefs(t, m, key, 2)
	go func() { third <- m.applyPinUpdate(ctx, key, true, []int{92}) }()
	awaitPinGateRefs(t, m, key, 3)
	unrelated := make(chan error, 1)
	go func() { unrelated <- m.applyPinUpdate(ctx, other, true, []int{99}) }()
	awaitPinResult(t, unrelated)
	close(release)
	released = true
	for _, result := range []<-chan error{first, second, third} {
		awaitPinResult(t, result)
	}
	var got []int
	for {
		select {
		case ev := <-events:
			d := ev.Data.(map[string]any)
			if d["peer_key"] == key {
				got = append(got, d["pinned_message"].(int))
			}
		default:
			if len(got) != 3 || got[0] != 80 || got[1] != 91 || got[2] != 92 {
				t.Fatalf("publication order = %v, want [80 91 92]", got)
			}
			rows, err := st.Dialogs()
			if err != nil {
				t.Fatal(err)
			}
			seen := map[string]int{}
			for _, d := range rows {
				seen[d.PeerKey] = d.PinnedMessage
			}
			if seen[key] != 92 || seen[other] != 99 {
				t.Fatalf("stored banners: %v", seen)
			}
			return
		}
	}
}

func TestPinCommitBarrierDrainsBeforeAccountWipe(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:7"
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 90}); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	session := m.pinSession()
	written, release := make(chan struct{}), make(chan struct{})
	released := false
	defer func() {
		if !released {
			close(release)
		}
	}()
	done := make(chan error, 1)
	go func() {
		done <- m.withPinGate(key, func() error {
			if err := m.commitPositivePin(ctx, session, key, 80); err != nil {
				return err
			}
			close(written)
			<-release
			return nil
		})
	}()
	select {
	case <-written:
	case <-time.After(5 * time.Second):
		t.Fatal("pin write did not land")
	}
	// Retire the identity before the actual logout-cache wipe, like Logout.
	m.mu.Lock()
	m.self = &Self{ID: 42}
	m.logoutCleanup = wipeLogoutAll
	m.mu.Unlock()
	wipe := make(chan error, 1)
	started := make(chan struct{})
	go func() {
		close(started)
		wipe <- m.logoutCache().wipeRows()
	}()
	<-started
	select {
	case err := <-wipe:
		t.Fatalf("account wipe passed an active commit: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	released = true
	awaitPinResult(t, done)
	awaitPinResult(t, wipe)
	// An old queued pin result must not restore data after the wipe.
	if err := m.withPinGate(key, func() error {
		return m.commitPositivePin(ctx, session, key, 81)
	}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 0 {
		t.Fatalf("retired account rows after pin/wipe: %+v %v", rows, err)
	}
}

func TestStoppedPinSessionCannotPublishAnOldRPCReply(t *testing.T) {
	m, st := keepManager(t)
	const key = "channel:7"
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 90}); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := m.hub.Subscribe()
	defer unsubscribe()
	ctx := context.WithValue(t.Context(), pinSessionKey{}, m.pinSession())
	// This synthetic manager has no client; stop still retires the admitted
	// update, even if nil client/run and its other fields compare equal.
	m.Stop()
	if err := m.applyPinUpdate(ctx, key, true, []int{80}); err != nil {
		t.Fatal(err)
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].PinnedMessage != 0 {
		t.Fatalf("old RPC pinned after stop: %+v %v", rows, err)
	}
	select {
	case ev := <-events:
		t.Fatalf("retired RPC emitted an event: %+v", ev)
	default:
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
		change       string
		rpcErr       error
		publish      bool
	}{
		{name: "remaining", returned: 8, answer: 40, want: 40, publish: true},
		{name: "confirmed empty", returned: 8, want: 0, publish: true},
		{name: "other user", returned: 9, answer: 40, want: 80},
		{name: "malformed pin", returned: 8, answer: -1, want: 80},
		{name: "offline", rpcErr: errors.New("offline"), want: 80},
		{name: "canceled", returned: 8, answer: 40, want: 80, canceled: true},
		{name: "same id repinned", returned: 8, answer: 40, want: 80, publish: true, change: "repin"},
		{name: "retired during lookup", returned: 8, answer: 40, want: 80, change: "stop"},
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
					switch tc.change {
					case "repin":
						if err := m.applyPinUpdate(c, key, true, []int{80}); err != nil {
							t.Fatal(err)
						}
					case "stop":
						m.Stop()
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
			select {
			case ev := <-events:
				t.Fatalf("extra private pin event: %+v", ev)
			default:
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
