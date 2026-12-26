package tg

import (
	"context"
	"errors"
	"testing"

	wire "github.com/gotd/td/tg"

	"uno/internal/store"
)

type fakeReplySource struct {
	reply wire.MessagesMessagesClass
	err   error
	// during runs inside the request, which is how a hide, a delete or a newer
	// edit lands while the answer is still on its way.
	during   func()
	channels int
	plain    int
}

func (f *fakeReplySource) ChannelsGetMessages(_ context.Context, _ *wire.ChannelsGetMessagesRequest) (wire.MessagesMessagesClass, error) {
	f.channels++
	if f.during != nil {
		f.during()
	}
	return f.reply, f.err
}

func (f *fakeReplySource) MessagesGetMessages(_ context.Context, _ []wire.InputMessageClass) (wire.MessagesMessagesClass, error) {
	f.plain++
	if f.during != nil {
		f.during()
	}
	return f.reply, f.err
}

func replyManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "channel:30", Kind: store.KindChannel, ID: 30, AccessHash: 130, Title: "News"}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertPeer(store.Peer{Key: "user:2", Kind: store.KindUser, ID: 2, Title: "Karim"}); err != nil {
		t.Fatal(err)
	}
	return m
}

// A quote whose original is not cached is fetched once, stored, and answered
// with the name and line a quote prints - and the next ask costs nothing.
func TestReplySourceFetchesWhatTheCacheDoesNotHold(t *testing.T) {
	m := replyManager(t)
	api := &fakeReplySource{reply: &wire.MessagesChannelMessages{
		Messages: []wire.MessageClass{&wire.Message{
			ID: 40, PeerID: &wire.PeerChannel{ChannelID: 30}, FromID: &wire.PeerUser{UserID: 2},
			Date: 1000, Message: "the line that was quoted",
		}},
		Chats: []wire.ChatClass{&wire.Channel{ID: 30, AccessHash: 130}},
		Users: []wire.UserClass{&wire.User{ID: 2, FirstName: "Karim"}},
	}}
	preview, err := m.replySource(context.Background(), api, live(), "channel:30", 40)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Text != "the line that was quoted" || preview.Name != "Karim" {
		t.Fatalf("preview = %+v, want the fetched line and its author", preview)
	}
	if api.channels != 1 {
		t.Fatalf("channel reads = %d, want one", api.channels)
	}
	// The row is stored, so the cache answers next time without a request.
	if _, ok, err := m.st.ReplyPreviewOf(context.Background(), "channel:30", 40); err != nil || !ok {
		t.Fatalf("fetched message not stored: ok=%v err=%v", ok, err)
	}
	if _, err := m.ReplySource(context.Background(), "channel:30", 40); err != nil {
		t.Fatal(err)
	}
	if api.channels != 1 {
		t.Fatalf("the cached row was fetched again: %d reads", api.channels)
	}
}

// A message that is not there, or one that belongs to another chat, is "gone"
// rather than a quote with no name.
func TestReplySourceAnswersGoneForWhatItCannotFind(t *testing.T) {
	m := replyManager(t)
	empty := &fakeReplySource{reply: &wire.MessagesMessages{Messages: nil}}
	if _, err := m.replySource(context.Background(), empty, live(), "channel:30", 40); !errors.Is(err, ErrReplySourceGone) {
		t.Fatalf("err = %v, want the gone answer", err)
	}

	// The answer carries a message from a different chat under the same id.
	other := &fakeReplySource{reply: &wire.MessagesChannelMessages{
		Messages: []wire.MessageClass{&wire.Message{ID: 40, PeerID: &wire.PeerChannel{ChannelID: 77}, Date: 1000, Message: "not this chat's"}},
	}}
	if _, err := m.replySource(context.Background(), other, live(), "channel:30", 40); !errors.Is(err, ErrReplySourceGone) {
		t.Fatalf("err = %v, want the gone answer for another chat's message", err)
	}
}

// A session that is gone never asks, and a reply from a retired session is not
// stored.
func TestReplySourceNeedsTheSessionItStartedWith(t *testing.T) {
	m := replyManager(t)
	api := &fakeReplySource{reply: &wire.MessagesChannelMessages{Messages: []wire.MessageClass{&wire.Message{ID: 40, PeerID: &wire.PeerChannel{ChannelID: 30}, Date: 1000, Message: "x"}}}}
	if _, err := m.replySource(context.Background(), api, func() bool { return false }, "channel:30", 40); !errors.Is(err, ErrReplySourceOffline) {
		t.Fatalf("err = %v, want the offline answer", err)
	}
	if api.channels+api.plain != 0 {
		t.Fatalf("asked Telegram without a session")
	}

	calls := 0
	retiring := func() bool { calls++; return calls < 3 }
	if _, err := m.replySource(context.Background(), api, retiring, "channel:30", 40); !errors.Is(err, ErrReplySourceOffline) {
		t.Fatalf("err = %v, want the offline answer for a retired session", err)
	}
	if _, ok, _ := m.st.ReplyPreviewOf(context.Background(), "channel:30", 40); ok {
		t.Fatalf("a retired session's message was stored")
	}
}

// A message this device hides has no quote line to print, and a quote is not a
// reason to ask Telegram for the line the hide removed.
func TestReplySourceNeverFetchesAMessageThisDeviceHides(t *testing.T) {
	m := replyManager(t)
	if err := m.st.UpsertMessage(store.Message{PeerKey: "channel:30", MsgID: 40, SenderKey: "user:2", TS: 1000,
		Text: "the line that was hidden"}); err != nil {
		t.Fatal(err)
	}
	if ok, err := m.st.HideMessage("channel:30", 40, true); err != nil || !ok {
		t.Fatalf("hiding the message: ok=%v err=%v", ok, err)
	}
	api := &fakeReplySource{reply: &wire.MessagesChannelMessages{
		Messages: []wire.MessageClass{&wire.Message{ID: 40, PeerID: &wire.PeerChannel{ChannelID: 30}, Date: 1000, Message: "the line that was hidden"}},
	}}
	if _, err := m.ReplySource(context.Background(), "channel:30", 40); !errors.Is(err, ErrReplySourceGone) {
		t.Fatalf("err = %v, want the gone answer for a hidden message", err)
	}
	if api.channels+api.plain != 0 {
		t.Fatalf("asked Telegram for a hidden message: %d reads", api.channels+api.plain)
	}
}

// A message a timer removes while the request is in flight is not brought back
// by the answer that was already on its way: the write belongs to the
// generation the request started in, and a removal recorded after it is the
// newer fact. The quote says the message is gone, and the row stays gone.
func TestReplySourceDoesNotBringBackAMessageRemovedWhileItFetched(t *testing.T) {
	m := replyManager(t)
	if err := m.st.UpsertMessage(store.Message{PeerKey: "channel:30", MsgID: 40, SenderKey: "user:2", TS: 1000,
		Text: "the message before the timer", AutoDelete: true}); err != nil {
		t.Fatal(err)
	}
	api := &fakeReplySource{reply: &wire.MessagesChannelMessages{
		Messages: []wire.MessageClass{&wire.Message{ID: 40, PeerID: &wire.PeerChannel{ChannelID: 30}, Date: 1000,
			Message: "the stale answer"}},
	}}
	api.during = func() {
		if err := m.st.DeleteMessage("channel:30", 40); err != nil {
			t.Errorf("deleting the message: %v", err)
		}
	}
	if _, err := m.replySource(context.Background(), api, live(), "channel:30", 40); !errors.Is(err, ErrReplySourceGone) {
		t.Fatalf("err = %v, want the gone answer", err)
	}
	if _, err := m.st.GetMessage("channel:30", 40); err == nil {
		t.Fatalf("the removed message was written back")
	}
}
