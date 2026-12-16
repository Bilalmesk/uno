package tg

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/config"
	"uno/internal/store"
)

// publicChannelFixture stands in for Telegram. It can only answer the two
// calls the interface allows, so a test cannot accidentally rely on a join.
type publicChannelFixture struct {
	channel     *tg.Channel
	resolveErr  error
	historyErr  error
	messages    []tg.MessageClass
	resolves    int
	histories   int
	lastRequest *tg.MessagesGetHistoryRequest
}

func (f *publicChannelFixture) ContactsResolveUsername(ctx context.Context, req *tg.ContactsResolveUsernameRequest) (*tg.ContactsResolvedPeer, error) {
	f.resolves++
	if f.resolveErr != nil {
		return nil, f.resolveErr
	}
	return &tg.ContactsResolvedPeer{
		Peer:  &tg.PeerChannel{ChannelID: f.channel.ID},
		Chats: []tg.ChatClass{f.channel},
	}, nil
}

func (f *publicChannelFixture) MessagesGetHistory(ctx context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	f.histories++
	f.lastRequest = req
	if f.historyErr != nil {
		return nil, f.historyErr
	}
	return &tg.MessagesChannelMessages{Messages: f.messages}, nil
}

func publicChannelManager(t *testing.T) *Manager {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return New(dir, config.Config{}, st, nil)
}

func readableFixture() *publicChannelFixture {
	return &publicChannelFixture{
		channel:  &tg.Channel{ID: 51, AccessHash: 123, Title: "Fixture news"},
		messages: []tg.MessageClass{&tg.Message{ID: 501, Date: 1700000000, Message: "fixture post"}},
	}
}

// A readable public channel comes back with its history, and the request asked
// for the preview limit rather than for nothing or for everything.
func TestPublicChannelHistoryIsReturned(t *testing.T) {
	m := publicChannelManager(t)
	fixture := readableFixture()
	result, err := m.readPublicChannel(context.Background(), fixture, "fixture_news", 0, func() bool { return true })
	if err != nil {
		t.Fatalf("readable channel: %v", err)
	}
	if result.Peer != "channel:51" {
		t.Fatalf("peer is %q, want channel:51", result.Peer)
	}
	if len(result.History) != 1 {
		t.Fatalf("readable channel returned %d messages, want 1", len(result.History))
	}
	if fixture.resolves != 1 || fixture.histories != 1 {
		t.Fatalf("resolve=%d history=%d, want 1 and 1", fixture.resolves, fixture.histories)
	}
	if fixture.lastRequest == nil || fixture.lastRequest.Limit != previewLimit {
		t.Fatalf("history was asked for with limit %v, want %d", fixture.lastRequest, previewLimit)
	}
	if _, ok := fixture.lastRequest.Peer.(*tg.InputPeerChannel); !ok {
		t.Fatalf("history was asked for %T, want the resolved channel", fixture.lastRequest.Peer)
	}
}

// A private channel is refused with its own sentinel, and the same session can
// still read a readable channel afterwards: without that twin the refusal would
// also pass when the client or the guard was broken.
func TestPrivateChannelRefusedWithSessionIntact(t *testing.T) {
	m := publicChannelManager(t)
	fixture := readableFixture()
	fixture.historyErr = tgerr.New(400, "CHANNEL_PRIVATE")
	result, err := m.readPublicChannel(context.Background(), fixture, "fixture_news", 0, func() bool { return true })
	if !errors.Is(err, errChannelPrivate) {
		t.Fatalf("private channel: got %v, want errChannelPrivate", err)
	}
	if errors.Is(err, errChannelRead) {
		t.Fatal("private channel fell through to the generic read error")
	}
	if result.Peer != "" {
		t.Fatalf("private channel returned peer %q, want none", result.Peer)
	}
	if fixture.histories != 1 {
		t.Fatalf("the read was attempted %d time(s), want 1", fixture.histories)
	}
	if _, err := m.st.GetPeer("channel:51"); err == nil {
		t.Fatal("a refused read wrote a peer row")
	}

	fixture.historyErr = nil
	result, err = m.readPublicChannel(context.Background(), fixture, "fixture_news", 0, func() bool { return true })
	if err != nil || len(result.History) != 1 {
		t.Fatalf("the same session could not read a readable channel afterwards: %v, %d messages", err, len(result.History))
	}
}

// A channel the account is not in is a different refusal from a private one, and
// the same twin applies.
func TestChannelNotJoinedRefusedWithSessionIntact(t *testing.T) {
	for _, code := range []string{"CHANNEL_INVALID", "PEER_ID_INVALID"} {
		t.Run(code, func(t *testing.T) {
			m := publicChannelManager(t)
			fixture := readableFixture()
			fixture.historyErr = tgerr.New(400, code)
			result, err := m.readPublicChannel(context.Background(), fixture, "fixture_news", 0, func() bool { return true })
			if !errors.Is(err, errChannelInvalid) {
				t.Fatalf("not-joined channel: got %v, want errChannelInvalid", err)
			}
			if errors.Is(err, errChannelPrivate) {
				t.Fatal("a not-joined channel was reported as private")
			}
			if result.Peer != "" {
				t.Fatalf("refused channel returned peer %q, want none", result.Peer)
			}
			if fixture.histories != 1 {
				t.Fatalf("the read was attempted %d time(s), want 1", fixture.histories)
			}
			if _, err := m.st.GetPeer("channel:51"); err == nil {
				t.Fatal("a refused read wrote a peer row")
			}
			fixture.historyErr = nil
			if _, err := m.readPublicChannel(context.Background(), fixture, "fixture_news", 0, func() bool { return true }); err != nil {
				t.Fatalf("the same session could not read a readable channel afterwards: %v", err)
			}
		})
	}
}

// The premise of the whole rework: opening a public link reads and never joins.
// The interface has no join method, nothing writes a membership row, and a
// retired guard stops the read before it leaves the process.
func TestPublicChannelReadNeverJoins(t *testing.T) {
	m := publicChannelManager(t)
	fixture := readableFixture()
	result, err := m.readPublicChannel(context.Background(), fixture, "fixture_news", 0, func() bool { return true })
	if err != nil {
		t.Fatalf("readable channel: %v", err)
	}
	if result.Peer != "channel:51" {
		t.Fatalf("peer is %q, want the resolved channel", result.Peer)
	}
	if _, err := m.st.GetPeer("channel:51"); err == nil {
		t.Fatal("a successful read wrote a peer row, so it is not read-only")
	}
	retired := readableFixture()
	if _, err := m.readPublicChannel(context.Background(), retired, "fixture_news", 0, func() bool { return false }); err == nil {
		t.Fatal("a retired guard still let the read run")
	}
	if retired.resolves != 0 || retired.histories != 0 {
		t.Fatalf("a retired guard made %d resolve and %d history call(s), want none", retired.resolves, retired.histories)
	}
}
