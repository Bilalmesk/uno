package tg

import (
	"context"
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

type fakePinSearch struct {
	pages []wire.MessagesMessagesClass
	err   error
	calls []*wire.MessagesSearchRequest
}

func (f *fakePinSearch) MessagesSearch(_ context.Context, req *wire.MessagesSearchRequest) (wire.MessagesMessagesClass, error) {
	f.calls = append(f.calls, req)
	if f.err != nil {
		return nil, f.err
	}
	if len(f.calls) > len(f.pages) {
		return &wire.MessagesMessages{}, nil
	}
	return f.pages[len(f.calls)-1], nil
}

func pinManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:10", Kind: store.KindChannel, ID: 10, AccessHash: 110, Title: "News"}); err != nil {
		t.Fatal(err)
	}
	return m
}

func pinnedMsg(id int, channel int64) *wire.Message {
	return &wire.Message{ID: id, PeerID: &wire.PeerChannel{ChannelID: channel}, Pinned: true}
}

func TestPinPreviewsStayInScope(t *testing.T) {
	m := pinManager(t)
	rows := []wire.MessageClass{}
	for i := 1; i <= 16; i++ {
		msg := pinnedMsg(i, 10)
		msg.Message = "  announcement  "
		switch i {
		case 1:
			msg.Noforwards = true
		case 2:
			msg.TTLPeriod = 20
		case 3:
			msg.Entities = []wire.MessageEntityClass{&wire.MessageEntitySpoiler{Length: 5}}
		case 4:
			msg.Pinned = false
		case 5:
			msg.PeerID = &wire.PeerChannel{ChannelID: 77}
		}
		rows = append(rows, msg)
	}
	api := &fakePinSearch{pages: []wire.MessagesMessagesClass{&wire.MessagesChannelMessages{Count: 14, Messages: rows}}}
	list, err := m.pins(t.Context(), api, live(), "channel:10")
	if err != nil || len(list.IDs) != 14 || len(list.Previews) != 9 || list.Previews[6] != "announcement" {
		t.Fatalf("pin previews %+v, error %v", list, err)
	}
	for id := range list.Previews {
		if id < 6 || id > 14 {
			t.Fatalf("unexpected preview %d", id)
		}
	}
}

// The list is the chat's pins, newest answer first, and it asks Telegram for
// pins and nothing else: a plain search would answer with the chat's messages.
func TestPinsAsksForPinsAndKeepsTelegramsOrder(t *testing.T) {
	m := pinManager(t)
	api := &fakePinSearch{pages: []wire.MessagesMessagesClass{&wire.MessagesChannelMessages{
		Count: 2,
		Messages: []wire.MessageClass{
			pinnedMsg(900, 10),
			pinnedMsg(700, 10),
			&wire.MessageEmpty{ID: 0},
		},
	}}}
	list, err := m.pins(context.Background(), api, live(), "channel:10")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.IDs) != 2 || list.IDs[0] != 900 || list.IDs[1] != 700 {
		t.Fatalf("ids = %v, want the two messages in the order Telegram sent them", list.IDs)
	}
	if !list.Complete || list.Total != 2 {
		t.Fatalf("list = %+v, want a complete list of 2", list)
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

// A row is admitted only when it belongs to this chat and carries Telegram's
// pinned flag: a search answer that carries another chat's message, or a row
// the chat does not pin, cannot become a pin the bar would step to.
func TestPinsAdmitsOnlyThisChatsPinnedRows(t *testing.T) {
	m := pinManager(t)
	api := &fakePinSearch{pages: []wire.MessagesMessagesClass{&wire.MessagesChannelMessages{
		Count: 4,
		Messages: []wire.MessageClass{
			pinnedMsg(900, 10),
			// Another chat's message with an id this chat also uses.
			pinnedMsg(900, 77),
			// A row from this chat that Telegram does not mark as pinned.
			&wire.Message{ID: 800, PeerID: &wire.PeerChannel{ChannelID: 10}},
			// The same pin twice in one answer.
			pinnedMsg(900, 10),
			pinnedMsg(700, 10),
		},
	}}}
	list, err := m.pins(context.Background(), api, live(), "channel:10")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.IDs) != 2 || list.IDs[0] != 900 || list.IDs[1] != 700 {
		t.Fatalf("ids = %v, want 900 and 700 once each", list.IDs)
	}
}

// More pins than one page: the walk continues until a short page, and the list
// says it is complete.
func TestPinsWalksPastTheFirstPage(t *testing.T) {
	m := pinManager(t)
	first := make([]wire.MessageClass, 0, pinPageLimit)
	for i := 0; i < pinPageLimit; i++ {
		first = append(first, pinnedMsg(5000-i, 10))
	}
	api := &fakePinSearch{pages: []wire.MessagesMessagesClass{
		&wire.MessagesChannelMessages{Count: pinPageLimit + 2, Messages: first},
		&wire.MessagesChannelMessages{Count: pinPageLimit + 2, Messages: []wire.MessageClass{
			pinnedMsg(400, 10), pinnedMsg(300, 10),
		}},
	}}
	list, err := m.pins(context.Background(), api, live(), "channel:10")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.IDs) != pinPageLimit+2 || !list.Complete {
		t.Fatalf("ids = %d complete = %v, want %d and complete", len(list.IDs), list.Complete, pinPageLimit+2)
	}
	if len(api.calls) != 2 || api.calls[1].OffsetID != 5000-pinPageLimit+1 {
		t.Fatalf("second page asked from %d, want the last id of the first page", api.calls[1].OffsetID)
	}
}

// A page that does not move the cursor ends the walk rather than asking the
// same question again, and a list cut off by the guard says so.
func TestPinsStopsWhenTheCursorStopsMoving(t *testing.T) {
	m := pinManager(t)
	full := make([]wire.MessageClass, 0, pinPageLimit)
	for i := 0; i < pinPageLimit; i++ {
		full = append(full, pinnedMsg(900, 10))
	}
	api := &fakePinSearch{pages: []wire.MessagesMessagesClass{
		&wire.MessagesChannelMessages{Count: 500, Messages: full},
		// The same page again: the cursor did not move, so the walk must stop.
		&wire.MessagesChannelMessages{Count: 500, Messages: full},
	}}
	list, err := m.pins(context.Background(), api, live(), "channel:10")
	if err != nil {
		t.Fatal(err)
	}
	if list.Complete {
		t.Fatalf("a page that could not move on was called complete: %+v", list)
	}
	if len(api.calls) != 2 {
		t.Fatalf("calls = %d, want two: the walk stops when the cursor stops moving", len(api.calls))
	}
	if list.Total != 500 {
		t.Fatalf("total = %d, want the count Telegram gave", list.Total)
	}
}

// Nothing pinned is an empty complete list; an answer that says nothing
// changed, to a request that carried no list, is not.
func TestPinsTellsEmptyFromUnknown(t *testing.T) {
	m := pinManager(t)
	empty, err := m.pins(context.Background(), &fakePinSearch{pages: []wire.MessagesMessagesClass{
		&wire.MessagesMessages{Messages: nil},
	}}, live(), "channel:10")
	if err != nil || len(empty.IDs) != 0 || !empty.Complete {
		t.Fatalf("empty chat = %+v, %v; want an empty complete list", empty, err)
	}

	unknown, err := m.pins(context.Background(), &fakePinSearch{pages: []wire.MessagesMessagesClass{
		&wire.MessagesMessagesNotModified{Count: 3},
	}}, live(), "channel:10")
	if !errors.Is(err, ErrPinsUnconfirmed) {
		t.Fatalf("err = %v, want the unconfirmed answer", err)
	}
	if unknown.IDs != nil {
		t.Fatalf("returned a list with an unknown answer: %+v", unknown)
	}
}

// A reply that arrives after the session moved on is not used, and a session
// that is already gone never asks.
func TestPinsNeedsTheSessionItStartedWith(t *testing.T) {
	m := pinManager(t)
	api := &fakePinSearch{pages: []wire.MessagesMessagesClass{
		&wire.MessagesChannelMessages{Messages: []wire.MessageClass{pinnedMsg(900, 10)}},
	}}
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
