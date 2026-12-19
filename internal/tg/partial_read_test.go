package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

type partialReadFake struct {
	readCalls []int
	chCalls   []int
	readErr   error
	after     func()
}

func (f *partialReadFake) MessagesReadHistory(_ context.Context, req *tg.MessagesReadHistoryRequest) (*tg.MessagesAffectedMessages, error) {
	f.readCalls = append(f.readCalls, req.MaxID)
	if f.after != nil {
		f.after()
	}
	if f.readErr != nil {
		return nil, f.readErr
	}
	return &tg.MessagesAffectedMessages{}, nil
}

func (f *partialReadFake) ChannelsReadHistory(_ context.Context, req *tg.ChannelsReadHistoryRequest) (bool, error) {
	f.chCalls = append(f.chCalls, req.MaxID)
	if f.after != nil {
		f.after()
	}
	if f.readErr != nil {
		return false, f.readErr
	}
	return true, nil
}

func partialFixture(t *testing.T, channel bool) (*Manager, string) {
	t.Helper()
	m := dialogPageManager(t)
	key, kind, id := "user:4", store.KindUser, 4
	if channel {
		key, kind = "channel:4", store.KindChannel
		if err := m.st.UpsertPeer(store.Peer{Key: key, ID: int64(id), Kind: kind, AccessHash: 99}); err != nil {
			t.Fatal(err)
		}
	} else if err := m.st.UpsertPeer(store.Peer{Key: key, ID: int64(id), Kind: kind}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: key, Unread: 5, ReadInbox: 10, TopMessage: 20, UnreadMark: false}); err != nil {
		t.Fatal(err)
	}
	return m, key
}

// A partial read sends Telegram the read (the authoritative evidence), keeps
// the confirmed cursor/unread untouched locally and records only provisional
// viewport progress; the event carries no unread number.
func TestPartialMarkReadSendsTelegramReadAndKeepsConfirmedStateSeparate(t *testing.T) {
	for _, channel := range []bool{false, true} {
		m, key := partialFixture(t, channel)
		events, stop := m.hub.Subscribe()
		defer stop()
		f := &partialReadFake{}
		if err := m.partialMarkRead(t.Context(), f, func() bool { return true }, key, 14); err != nil {
			t.Fatalf("partial read: %v", err)
		}
		if channel {
			if len(f.chCalls) != 1 || f.chCalls[0] != 14 || len(f.readCalls) != 0 {
				t.Fatalf("channel partial read calls: read=%v channel=%v", f.readCalls, f.chCalls)
			}
		} else if len(f.readCalls) != 1 || f.readCalls[0] != 14 || len(f.chCalls) != 0 {
			t.Fatalf("user partial read calls: read=%v channel=%v", f.readCalls, f.chCalls)
		}
		row := actionRowByKey(t, m, key)
		if row.Unread != 5 || row.ReadInbox != 10 || row.UnreadMark || row.ReadProvisional != 14 {
			t.Fatalf("partial read changed confirmed state: %+v", row)
		}
		select {
		case event := <-events:
			data, ok := event.Data.(map[string]any)
			if event.Type != "dialog_meta" || !ok || data["provisional_read"] != true || data["read_provisional"] != 14 {
				t.Fatalf("unexpected event: %+v", event)
			}
			for _, forbidden := range []string{"unread", "read_inbox", "unread_mark", "partial_read"} {
				if _, present := data[forbidden]; present {
					t.Fatalf("provisional event claimed confirmed field %q: %+v", forbidden, data)
				}
			}
		default:
			t.Fatal("no provisional event published")
		}
	}
}

// Ghost mode's hidden read sends Telegram nothing; the local provisional floor
// still advances and nothing claims the read is confirmed.
func TestPartialMarkReadGhostIsLocalOnly(t *testing.T) {
	m, key := partialFixture(t, false)
	if err := m.SetGhost(t.Context(), GhostSettings{HideRead: true}); err != nil {
		t.Fatal(err)
	}
	events, stop := m.hub.Subscribe()
	defer stop()
	f := &partialReadFake{}
	if err := m.partialMarkRead(t.Context(), f, func() bool { return true }, key, 15); err != nil {
		t.Fatal(err)
	}
	if len(f.readCalls) != 0 || len(f.chCalls) != 0 {
		t.Fatalf("ghost partial read called Telegram: %v %v", f.readCalls, f.chCalls)
	}
	row := actionRowByKey(t, m, key)
	if row.ReadInbox != 10 || row.Unread != 5 || row.ReadProvisional != 15 {
		t.Fatalf("ghost partial row: %+v", row)
	}
	select {
	case event := <-events:
		data := event.Data.(map[string]any)
		if data["provisional_read"] != true || data["read_provisional"] != 15 {
			t.Fatalf("ghost event: %+v", event)
		}
	default:
		t.Fatal("ghost partial read published no provisional event")
	}
}

// Offline, retired (account switch), cancelled and failing reads never record
// provisional progress or publish an event.
func TestPartialMarkReadRefusalsRecordNothing(t *testing.T) {
	for _, name := range []string{"offline", "retired", "cancelled", "telegram error"} {
		t.Run(name, func(t *testing.T) {
			m, key := partialFixture(t, false)
			events, stop := m.hub.Subscribe()
			defer stop()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			f := &partialReadFake{}
			active := func() bool { return name != "retired" }
			if name == "cancelled" {
				cancel()
			}
			if name == "telegram error" {
				f.readErr = errors.New("Telegram said no")
			}
			var api readHistoryRPC = f
			if name == "offline" {
				api = nil
			}
			err := m.partialMarkRead(ctx, api, active, key, 16)
			if name == "telegram error" {
				if err == nil {
					t.Fatal("Telegram failure was swallowed")
				}
			} else if name == "cancelled" {
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancelled: want context.Canceled, got %v", err)
				}
			} else if !errors.Is(err, ErrReadOffline) {
				t.Fatalf("%s: want ErrReadOffline, got %v", name, err)
			}
			row := actionRowByKey(t, m, key)
			if row.ReadProvisional != 0 || row.ReadInbox != 10 || row.Unread != 5 {
				t.Fatalf("%s recorded state: %+v", name, row)
			}
			select {
			case event := <-events:
				t.Fatalf("%s published event: %+v", name, event)
			default:
			}
		})
	}
}

// A newer arrival while the reader is in the historical view only raises the
// top and count; the provisional floor never jumps past the new message and
// the confirmed cursor stays where Telegram left it.
func TestPartialMarkReadKeepsAProvisionalBoundaryBelowANewArrival(t *testing.T) {
	m, key := partialFixture(t, false)
	if err := m.st.TouchDialog(key, 21, 2000, 1); err != nil {
		t.Fatal(err)
	}
	f := &partialReadFake{}
	// The arrival raised the top to 21: a boundary at 21 would be a whole-chat
	// read and is refused before Telegram is told anything; a boundary below
	// it stays provisional.
	if err := m.partialMarkRead(t.Context(), f, func() bool { return true }, key, 21); err != nil {
		t.Fatal(err)
	}
	if len(f.readCalls) != 0 {
		t.Fatalf("a whole-chat boundary reached Telegram: %v", f.readCalls)
	}
	row := actionRowByKey(t, m, key)
	if row.ReadProvisional != 0 {
		t.Fatalf("a boundary at the new top was treated as provisional progress: %+v", row)
	}
	if err := m.partialMarkRead(t.Context(), f, func() bool { return true }, key, 20); err != nil {
		t.Fatal(err)
	}
	row = actionRowByKey(t, m, key)
	if row.ReadProvisional != 20 || row.Unread != 6 || row.TopMessage != 21 || row.ReadInbox != 10 {
		t.Fatalf("provisional read after arrival: %+v", row)
	}
	if len(f.readCalls) != 1 || f.readCalls[0] != 20 {
		t.Fatalf("provisional read calls: %v", f.readCalls)
	}
}

func actionRowByKey(t *testing.T, m *Manager, key string) store.Dialog {
	t.Helper()
	rows, err := m.st.Dialogs()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range rows {
		if r.PeerKey == key {
			return r
		}
	}
	t.Fatalf("no dialog row for %s", key)
	return store.Dialog{}
}
