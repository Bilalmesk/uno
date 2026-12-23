package tg

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// deleteFake records which delete call a chat made and can refuse it, so the
// two things that must be true can be asserted without a connection: a channel
// goes through channels.deleteMessages, and nothing leaves the cache unless the
// call that deletes it succeeded.
type deleteFake struct {
	t       *testing.T
	calls   []string
	channel *tg.InputChannel
	ids     []int
	revoke  *bool
	fail    error
}

func (f *deleteFake) MessagesDeleteMessages(_ context.Context, req *tg.MessagesDeleteMessagesRequest) (*tg.MessagesAffectedMessages, error) {
	f.calls = append(f.calls, "messages.deleteMessages")
	f.ids = req.ID
	revoke := req.Revoke
	f.revoke = &revoke
	if f.fail != nil {
		return nil, f.fail
	}
	return &tg.MessagesAffectedMessages{}, nil
}

func (f *deleteFake) ChannelsDeleteMessages(_ context.Context, req *tg.ChannelsDeleteMessagesRequest) (*tg.MessagesAffectedMessages, error) {
	f.calls = append(f.calls, "channels.deleteMessages")
	ch, ok := req.Channel.(*tg.InputChannel)
	if !ok {
		f.t.Fatalf("a channel delete carried %T", req.Channel)
	}
	f.channel = ch
	f.ids = req.ID
	if f.fail != nil {
		return nil, f.fail
	}
	return &tg.MessagesAffectedMessages{}, nil
}

// deleteManager is a manager with one channel, one basic group and one person
// cached, each holding message 5.
func deleteManager(t *testing.T) *Manager {
	t.Helper()
	m := dialogPageManager(t)
	for _, p := range []store.Peer{
		{Key: "channel:9", Kind: store.KindChannel, ID: 9, AccessHash: 77, Group: true},
		{Key: "chat:3", Kind: store.KindChat, ID: 3},
		{Key: "user:4", Kind: store.KindUser, ID: 4, AccessHash: 55},
	} {
		if err := m.st.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
		if err := m.st.UpsertMessage(store.Message{PeerKey: p.Key, MsgID: 5, Text: "hello"}); err != nil {
			t.Fatal(err)
		}
	}
	return m
}

func isCached(t *testing.T, m *Manager, key string, id int) bool {
	t.Helper()
	if _, err := m.st.GetMessage(key, id); err != nil {
		return false
	}
	return true
}

// A supergroup or channel message is deleted with channels.deleteMessages. Sent
// through messages.deleteMessages it comes back successful and deletes nothing,
// which is how a bubble used to disappear while the message stayed on Telegram.
func TestDeletingInAChannelCallsChannelsDeleteMessages(t *testing.T) {
	m := deleteManager(t)
	f := &deleteFake{t: t}

	if err := m.deleteMessages(t.Context(), f, "channel:9", []int{5}, true); err != nil {
		t.Fatal(err)
	}
	if want := []string{"channels.deleteMessages"}; !reflect.DeepEqual(f.calls, want) {
		t.Fatalf("a channel delete made %v; want %v", f.calls, want)
	}
	if f.channel == nil || f.channel.ChannelID != 9 || f.channel.AccessHash != 77 {
		t.Fatalf("channel delete targeted %+v; want channel 9 with hash 77", f.channel)
	}
	if !reflect.DeepEqual(f.ids, []int{5}) {
		t.Fatalf("channel delete carried ids %v; want [5]", f.ids)
	}
	if isCached(t, m, "channel:9", 5) {
		t.Fatal("the message is still cached after a delete Telegram accepted")
	}
}

// "Delete for me" in a channel is a local hide: Telegram's channels.deleteMessages
// has no other form, so calling it would delete the message for everyone.
func TestDeletingForMeInAChannelNeverReachesTheServer(t *testing.T) {
	m := deleteManager(t)
	f := &deleteFake{t: t}

	if err := m.deleteMessages(t.Context(), f, "channel:9", []int{5}, false); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 0 {
		t.Fatalf("a delete for me in a channel made %v; that deletes it for everyone", f.calls)
	}
	if isCached(t, m, "channel:9", 5) {
		t.Fatal("the message is still on screen after a delete for me")
	}
}

// The cache follows Telegram: a refused delete leaves the message where it is,
// so the bubble cannot vanish while the message is still there.
func TestARefusedChannelDeleteLeavesTheCacheAlone(t *testing.T) {
	m := deleteManager(t)
	f := &deleteFake{t: t, fail: errors.New("CHANNEL_INVALID")}

	err := m.deleteMessages(t.Context(), f, "channel:9", []int{5}, true)
	if err == nil {
		t.Fatal("a refused channel delete reported success")
	}
	if !isCached(t, m, "channel:9", 5) {
		t.Fatal("the cache dropped a message Telegram refused to delete")
	}
}

// Private chats and basic groups keep the account-wide call, and the revoke
// flag still decides whether the other side loses the message.
func TestDeletingOutsideAChannelKeepsMessagesDeleteMessages(t *testing.T) {
	for _, key := range []string{"user:4", "chat:3"} {
		for _, revoke := range []bool{true, false} {
			t.Run(key, func(t *testing.T) {
				m := deleteManager(t)
				f := &deleteFake{t: t}

				if err := m.deleteMessages(t.Context(), f, key, []int{5}, revoke); err != nil {
					t.Fatal(err)
				}
				if want := []string{"messages.deleteMessages"}; !reflect.DeepEqual(f.calls, want) {
					t.Fatalf("%s made %v; want %v", key, f.calls, want)
				}
				if f.revoke == nil {
					t.Fatalf("%s sent no revoke flag; want %v", key, revoke)
				}
				if *f.revoke != revoke {
					t.Fatalf("%s sent revoke=%v; want %v", key, *f.revoke, revoke)
				}
				if isCached(t, m, key, 5) {
					t.Fatal("the message is still cached after a delete Telegram accepted")
				}
			})
		}
	}
}

// No client is a sentence, not a panic: the old path dereferenced it.
func TestDeletingWithoutAClientSaysSo(t *testing.T) {
	m := deleteManager(t)

	err := m.DeleteMessages(t.Context(), "user:4", []int{5}, true)
	if err == nil || !strings.Contains(err.Error(), "not connected") {
		t.Fatalf("deleting with no client returned %v; want a sentence about not being connected", err)
	}
	if !isCached(t, m, "user:4", 5) {
		t.Fatal("a delete that never reached Telegram dropped the message anyway")
	}
}

// This one goes through the real client, so it compiles against the code as it
// was and fails there: a channel delete used to arrive as
// messages.deleteMessages, which cannot delete a channel message.
func TestADeleteInAChannelReachesChannelsDeleteMessages(t *testing.T) {
	var (
		mu    sync.Mutex
		calls []string
		ids   []int
		got   *tg.InputChannel
	)
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			mu.Lock()
			defer mu.Unlock()
			switch req := in.(type) {
			case *tg.MessagesDeleteMessagesRequest:
				calls = append(calls, "messages.deleteMessages")
				ids = req.ID
			case *tg.ChannelsDeleteMessagesRequest:
				calls = append(calls, "channels.deleteMessages")
				ids = req.ID
				ch, ok := req.Channel.(*tg.InputChannel)
				if !ok {
					return fmt.Errorf("channel delete carried %T", req.Channel)
				}
				got = ch
			default:
				return fmt.Errorf("unexpected mock RPC %T", in)
			}
			if box, ok := out.(*tg.MessagesAffectedMessages); ok {
				box.Pts = 1
			}
			return nil
		}
	})
	m := deleteManager(t)
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})

	if err := m.DeleteMessages(t.Context(), "channel:9", []int{5}, true); err != nil {
		t.Fatal(err)
	}
	if want := []string{"channels.deleteMessages"}; !reflect.DeepEqual(calls, want) {
		t.Fatalf("a delete in a channel sent %v; want %v", calls, want)
	}
	if got == nil || got.ChannelID != 9 || got.AccessHash != 77 {
		t.Fatalf("channel delete targeted %+v; want channel 9 with hash 77", got)
	}
	if !reflect.DeepEqual(ids, []int{5}) {
		t.Fatalf("channel delete carried ids %v; want [5]", ids)
	}
	if isCached(t, m, "channel:9", 5) {
		t.Fatal("the message is still cached after a delete Telegram accepted")
	}
}

// A message that arrived as a stand-in has an id this machine made up. Its copy
// reached the other side, and Telegram's copy cannot be named from here, so
// "delete for everyone" is refused rather than faked: removing the local row and
// reporting success would claim the recipient lost a message that is still there.
func TestDeletingAStandInForEveryoneIsRefused(t *testing.T) {
	m := deleteManager(t)
	f := &deleteFake{t: t}
	const synth = synthBase + 4
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: synth, Text: "sent before the id came"}); err != nil {
		t.Fatal(err)
	}

	if err := m.deleteMessages(t.Context(), f, "user:4", []int{synth}, true); !errors.Is(err, ErrStandInDeleteForEveryone) {
		t.Fatalf("a stand-in deleted for everyone reported %v, want the refusal", err)
	}
	if len(f.calls) != 0 {
		t.Fatalf("a stand-in delete made %v; its id is not one Telegram knows", f.calls)
	}
	if !isCached(t, m, "user:4", synth) {
		t.Fatal("the row was removed under a refusal, so the reader sees a delete that did not happen")
	}
}

// A mixed delete is refused too: the caller asked for everyone, and one of the
// ids cannot be reached from here.
func TestDeletingARealMessageWithAStandInForEveryoneIsRefused(t *testing.T) {
	m := deleteManager(t)
	f := &deleteFake{t: t}
	const synth = synthBase + 5
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: synth, Text: "sent before the id came"}); err != nil {
		t.Fatal(err)
	}

	if err := m.deleteMessages(t.Context(), f, "user:4", []int{5, synth}, true); !errors.Is(err, ErrStandInDeleteForEveryone) {
		t.Fatalf("a mixed delete for everyone reported %v, want the refusal", err)
	}
	if len(f.calls) != 0 {
		t.Fatalf("the delete made %v before refusing", f.calls)
	}
	if !isCached(t, m, "user:4", 5) || !isCached(t, m, "user:4", synth) {
		t.Fatal("a refused delete removed rows")
	}
}

// "Delete for me" on a stand-in is this machine's own row and nothing else: it
// goes, with no call, and nothing is claimed about the other side.
func TestDeletingAStandInForMeRemovesOnlyThisRow(t *testing.T) {
	m := deleteManager(t)
	f := &deleteFake{t: t}
	const synth = synthBase + 6
	if err := m.st.UpsertMessage(store.Message{PeerKey: "user:4", MsgID: synth, Text: "sent before the id came"}); err != nil {
		t.Fatal(err)
	}

	if err := m.deleteMessages(t.Context(), f, "user:4", []int{synth}, false); err != nil {
		t.Fatalf("a stand-in deleted for me reported %v", err)
	}
	if len(f.calls) != 0 {
		t.Fatalf("a delete for me made %v", f.calls)
	}
	if isCached(t, m, "user:4", synth) {
		t.Fatal("the stand-in is still on screen after a delete for me")
	}
}
