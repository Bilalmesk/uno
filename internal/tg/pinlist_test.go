package tg

import (
	"context"
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

type fakePinSearch struct {
	reply wire.MessagesMessagesClass
	err   error
	calls []*wire.MessagesSearchRequest
}

func (f *fakePinSearch) MessagesSearch(_ context.Context, req *wire.MessagesSearchRequest) (wire.MessagesMessagesClass, error) {
	f.calls = append(f.calls, req)
	return f.reply, f.err
}

func pinManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:10", Kind: store.KindChannel, ID: 10, AccessHash: 110, Title: "News"}); err != nil {
		t.Fatal(err)
	}
	return m
}

// The list is the chat's pins, newest first, and it asks Telegram for pins and
// nothing else: a plain search would answer with the chat's messages instead.
func TestPinsAsksForPinsAndKeepsTelegramsOrder(t *testing.T) {
	m := pinManager(t)
	api := &fakePinSearch{reply: &wire.MessagesChannelMessages{
		Messages: []wire.MessageClass{
			&wire.Message{ID: 900, PeerID: &wire.PeerChannel{ChannelID: 10}},
			&wire.Message{ID: 700, PeerID: &wire.PeerChannel{ChannelID: 10}},
			&wire.MessageEmpty{ID: 0},
		},
	}}
	ids, err := m.pins(context.Background(), api, live(), "channel:10")
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 2 || ids[0] != 900 || ids[1] != 700 {
		t.Fatalf("ids = %v, want the two messages in the order Telegram sent them", ids)
	}
	if len(api.calls) != 1 {
		t.Fatalf("calls = %d, want one", len(api.calls))
	}
	if _, ok := api.calls[0].Filter.(*wire.InputMessagesFilterPinned); !ok {
		t.Fatalf("asked for %T, want the pinned filter", api.calls[0].Filter)
	}
	if api.calls[0].Q != "" || api.calls[0].Limit != pinPageLimit {
		t.Fatalf("request = %+v, want no query and the page limit", api.calls[0])
	}
}

// A chat with one pin answers one id, and a chat with none answers an empty
// list rather than an error: nothing pinned is a fact, not a failure.
func TestPinsAnswersEmptyForAChatWithNothingPinned(t *testing.T) {
	m := pinManager(t)
	api := &fakePinSearch{reply: &wire.MessagesMessages{Messages: nil}}
	ids, err := m.pins(context.Background(), api, live(), "channel:10")
	if err != nil {
		t.Fatal(err)
	}
	if len(ids) != 0 {
		t.Fatalf("ids = %v, want none", ids)
	}
}

// A reply that arrives after the session moved on is not used, and a session
// that is already gone never asks.
func TestPinsNeedsTheSessionItStartedWith(t *testing.T) {
	m := pinManager(t)
	api := &fakePinSearch{reply: &wire.MessagesMessages{Messages: []wire.MessageClass{&wire.Message{ID: 900}}}}
	if _, err := m.pins(context.Background(), api, func() bool { return false }, "channel:10"); !errors.Is(err, ErrPinsOffline) {
		t.Fatalf("err = %v, want the offline answer", err)
	}
	if len(api.calls) != 0 {
		t.Fatalf("asked Telegram without a session: %d calls", len(api.calls))
	}

	calls := 0
	retiring := func() bool { calls++; return calls < 3 }
	if _, err := m.pins(context.Background(), api, retiring, "channel:10"); !errors.Is(err, ErrPinsOffline) {
		t.Fatalf("err = %v, want the offline answer for a retired session", err)
	}
}
