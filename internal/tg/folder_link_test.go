package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// folderReadFixture implements only chatlistReadRPC. That is the read-only
// property as a type-level fact: it has no join method, so a read path that
// tried to join would not compile. Its zero-value join counter is therefore not
// a promise anyone has to keep, it is a thing that cannot happen.
type folderReadFixture struct {
	t       *testing.T
	invite  tg.ChatlistsChatlistInviteClass
	err     error
	checks  int
	onCheck func()
}

func (f *folderReadFixture) ChatlistsCheckChatlistInvite(_ context.Context, slug string) (tg.ChatlistsChatlistInviteClass, error) {
	f.t.Helper()
	if slug != "FixtureFolder" {
		f.t.Fatal("the read was not asked about the exact fixture slug")
	}
	f.checks++
	if f.onCheck != nil {
		f.onCheck()
	}
	return f.invite, f.err
}

type folderJoinFixture struct {
	t      *testing.T
	err    error
	joins  int
	slug   string
	peers  []tg.InputPeerClass
	onJoin func()
}

func (f *folderJoinFixture) ChatlistsJoinChatlistInvite(_ context.Context, req *tg.ChatlistsJoinChatlistInviteRequest) (tg.UpdatesClass, error) {
	f.t.Helper()
	f.joins++
	f.slug = req.Slug
	f.peers = req.Peers
	if f.onJoin != nil {
		f.onJoin()
	}
	if f.err != nil {
		return nil, f.err
	}
	return &tg.UpdatesTooLong{}, nil
}

func fixtureFolderInvite() *tg.ChatlistsChatlistInvite {
	return &tg.ChatlistsChatlistInvite{
		Title: tg.TextWithEntities{Text: " Courses hub "},
		Peers: []tg.PeerClass{
			&tg.PeerChannel{ChannelID: 81},
			&tg.PeerChannel{ChannelID: 82},
			&tg.PeerChannel{ChannelID: 83},
		},
		Chats: []tg.ChatClass{
			&tg.Channel{ID: 81, Title: "Alexander [ Public Users ]", Megagroup: true, ParticipantsCount: 25159},
			&tg.Channel{ID: 82, Title: "ILLEGAL SERVER", ParticipantsCount: 28117},
			&tg.Channel{ID: 83, Title: "Courses Hub [ Updates ]", Megagroup: true, ParticipantsCount: 56171},
		},
	}
}

// TestFolderLinkReadListsChatsAndJoinsNothing is the premise of the whole
// change: opening a folder link reads the list and subscribes to nothing.
func TestFolderLinkReadListsChatsAndJoinsNothing(t *testing.T) {
	read := &folderReadFixture{t: t, invite: fixtureFolderInvite()}
	manager := &Manager{}
	preview, err := manager.readFolderLink(t.Context(), read, "FixtureFolder", func() bool { return true })
	if err != nil {
		t.Fatalf("read failed: %v", err)
	}
	if preview.Title != "Courses hub" || preview.Already || preview.Slug != "FixtureFolder" {
		t.Fatalf("preview %+v", preview)
	}
	if len(preview.Chats) != 3 || read.checks != 1 {
		t.Fatalf("chats %+v after %d checks", preview.Chats, read.checks)
	}
	want := FolderLinkChat{Peer: "channel:82", Title: "ILLEGAL SERVER", Kind: "channel", Subscribers: 28117}
	if preview.Chats[1] != want {
		t.Fatalf("row %+v, want %+v", preview.Chats[1], want)
	}
	if preview.Chats[0].Kind != "group" {
		t.Fatalf("a megagroup has to read as a group, got %q", preview.Chats[0].Kind)
	}
	// Nothing in this test can join: the fixture has no join method. The proof is
	// the type, not a counter.
}

// TestFolderLinkAlreadyAddedIsANoOpNotAFailure: a folder already on the account
// says so, and joins nothing.
func TestFolderLinkAlreadyAddedIsANoOpNotAFailure(t *testing.T) {
	read := &folderReadFixture{t: t, invite: &tg.ChatlistsChatlistInviteAlready{
		Chats: []tg.ChatClass{&tg.Channel{ID: 81, Title: "Courses hub"}},
	}}
	preview, err := (&Manager{}).readFolderLink(t.Context(), read, "FixtureFolder", func() bool { return true })
	if err != nil {
		t.Fatalf("an already-added folder is not an error: %v", err)
	}
	if !preview.Already || preview.Title != "Courses hub" || len(preview.Chats) != 0 {
		t.Fatalf("preview %+v", preview)
	}
}

// TestFolderLinkRefusalsKeepTheirOwnMeaning, with the positive twin in the same
// test: after a refusal the same fixture reads a good link. An assertion that
// only checked "there was an error" would also pass on a dead session.
func TestFolderLinkRefusalsKeepTheirOwnMeaning(t *testing.T) {
	for _, tc := range []struct {
		name   string
		invite tg.ChatlistsChatlistInviteClass
		err    error
		want   error
	}{
		{name: "expired slug", err: tgerr.New(400, "INVITE_SLUG_EXPIRED"), want: errFolderLinkGone},
		{name: "empty slug", err: tgerr.New(400, "INVITE_SLUG_EMPTY"), want: errFolderLinkGone},
		{name: "too many folders", err: tgerr.New(400, "CHATLISTS_TOO_MUCH"), want: errFolderLinkGone},
		{name: "nothing to join", invite: &tg.ChatlistsChatlistInvite{Title: tg.TextWithEntities{Text: "Empty"}}, want: errFolderLinkGone},
	} {
		t.Run(tc.name, func(t *testing.T) {
			read := &folderReadFixture{t: t, invite: tc.invite, err: tc.err}
			manager := &Manager{}
			if _, err := manager.readFolderLink(t.Context(), read, "FixtureFolder", func() bool { return true }); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			// Positive twin: the same fixture, same session, reads a real folder.
			read.invite, read.err = fixtureFolderInvite(), nil
			preview, err := manager.readFolderLink(t.Context(), read, "FixtureFolder", func() bool { return true })
			if err != nil || len(preview.Chats) != 3 {
				t.Fatalf("the twin must still read a good link: %+v %v", preview, err)
			}
		})
	}
}

// seededManager is a Manager with a real store holding channel:81. The twins in
// the tests below join a real selection, and resolving one needs a peer the
// store knows about, so a bare &Manager{} cannot run them.
func seededManager(t *testing.T) *Manager {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.UpsertPeer(store.Peer{Key: "channel:81", Kind: store.KindChannel, ID: 81, AccessHash: 810081}); err != nil {
		t.Fatalf("seed channel:81: %v", err)
	}
	return &Manager{st: st}
}

// TestFolderLinkJoinSendsOnlyTheSelectedChats is the button's contract: the
// selection is deduplicated, the junk key is dropped, and what reaches Telegram
// is the peer type its schema uses for each chat. A channel goes as
// InputPeerChannel with the access hash the store holds; a basic group goes as
// InputPeerChat, which carries only the chat ID because that is all the schema
// asks for. gotd's InputPeerClass is implemented by the InputPeer* types alone -
// InputChannel is the chat object, not a peer - so asserting one peer type
// across a mixed selection could never pass.
func TestFolderLinkJoinSendsOnlyTheSelectedChats(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	for _, peer := range []store.Peer{
		{Key: "channel:81", Kind: store.KindChannel, ID: 81, AccessHash: 810081},
		{Key: "channel:83", Kind: store.KindChannel, ID: 83, AccessHash: 830083},
		{Key: "chat:9", Kind: store.KindChat, ID: 9},
	} {
		if err := st.UpsertPeer(peer); err != nil {
			t.Fatalf("seed %s: %v", peer.Key, err)
		}
	}
	join := &folderJoinFixture{t: t}
	joined, err := (&Manager{st: st}).joinFolderLink(t.Context(), join, "FixtureFolder",
		[]string{"channel:81", "channel:83", "channel:81", "not-a-peer", "chat:9"}, func() bool { return true })
	if err != nil {
		t.Fatalf("join failed: %v", err)
	}
	if joined != 3 || join.joins != 1 || join.slug != "FixtureFolder" {
		t.Fatalf("joined %d, rpcs %d, slug %q", joined, join.joins, join.slug)
	}
	if len(join.peers) != 3 {
		t.Fatalf("peers %+v", join.peers)
	}
	// Index 0: channel:81, the first channel in the selection.
	if channel, ok := join.peers[0].(*tg.InputPeerChannel); !ok || channel.ChannelID != 81 || channel.AccessHash != 810081 {
		t.Fatalf("peer 0 is %T %+v, want *tg.InputPeerChannel{81, 810081}", join.peers[0], join.peers[0])
	}
	// Index 1: channel:83, the second channel; channel:81's repeat was dropped.
	if channel, ok := join.peers[1].(*tg.InputPeerChannel); !ok || channel.ChannelID != 83 || channel.AccessHash != 830083 {
		t.Fatalf("peer 1 is %T %+v, want *tg.InputPeerChannel{83, 830083}", join.peers[1], join.peers[1])
	}
	// Index 2: chat:9, a basic group. Telegram's inputPeerChat carries only the
	// ID, so there is no access hash to compare.
	if chat, ok := join.peers[2].(*tg.InputPeerChat); !ok || chat.ChatID != 9 {
		t.Fatalf("peer 2 is %T %+v, want *tg.InputPeerChat{9}", join.peers[2], join.peers[2])
	}
}

// TestFolderLinkCarriesABasicGroup: a folder link is not channels only. Telegram
// lists a basic group as PeerChat with a tg.Chat behind it, and the dialog has to
// offer it under the key the join path will turn back into an InputPeerChat.
func TestFolderLinkCarriesABasicGroup(t *testing.T) {
	read := &folderReadFixture{t: t, invite: &tg.ChatlistsChatlistInvite{
		Title: tg.TextWithEntities{Text: "Mixed folder"},
		Peers: []tg.PeerClass{&tg.PeerChannel{ChannelID: 81}, &tg.PeerChat{ChatID: 9}},
		Chats: []tg.ChatClass{
			&tg.Channel{ID: 81, Title: "Channel one", ParticipantsCount: 100},
			&tg.Chat{ID: 9, Title: "Basic group", ParticipantsCount: 12},
		},
	}}
	preview, err := (&Manager{}).readFolderLink(t.Context(), read, "FixtureFolder", func() bool { return true })
	if err != nil {
		t.Fatalf("read failed: %v", err)
	}
	want := []FolderLinkChat{
		{Peer: "channel:81", Title: "Channel one", Kind: "channel", Subscribers: 100},
		{Peer: "chat:9", Title: "Basic group", Kind: "group", Subscribers: 12},
	}
	if len(preview.Chats) != len(want) {
		t.Fatalf("chats %+v", preview.Chats)
	}
	for i := range want {
		if preview.Chats[i] != want[i] {
			t.Fatalf("row %d is %+v, want %+v", i, preview.Chats[i], want[i])
		}
	}
}

// TestFolderLinkJoinWithNothingSelectedIsANoOp: an empty selection sends no
// request at all, and the positive twin in the same test proves the fixture can
// still see a join when one is asked for.
func TestFolderLinkJoinWithNothingSelectedIsANoOp(t *testing.T) {
	join := &folderJoinFixture{t: t}
	manager := seededManager(t)
	for _, selected := range [][]string{nil, {}, {"not-a-peer"}} {
		joined, err := manager.joinFolderLink(t.Context(), join, "FixtureFolder", selected, func() bool { return true })
		if err != nil || joined != 0 {
			t.Fatalf("empty selection: joined %d, err %v", joined, err)
		}
	}
	if join.joins != 0 {
		t.Fatalf("an empty selection sent %d joins", join.joins)
	}
	// Positive twin: one real chat and the fixture sees exactly one request.
	if _, err := manager.joinFolderLink(t.Context(), join, "FixtureFolder", []string{"channel:81"}, func() bool { return true }); err != nil {
		t.Fatalf("twin failed: %v", err)
	}
	if join.joins != 1 {
		t.Fatalf("the twin must produce exactly one join, got %d", join.joins)
	}
}

// TestFolderLinkJoinRefusalIsNotSuccess, with its twin: a refused join reports
// the join error, and the same fixture then joins successfully.
func TestFolderLinkJoinRefusalIsNotSuccess(t *testing.T) {
	join := &folderJoinFixture{t: t, err: tgerr.New(400, "CHANNEL_INVALID")}
	manager := seededManager(t)
	joined, err := manager.joinFolderLink(t.Context(), join, "FixtureFolder", []string{"channel:81"}, func() bool { return true })
	if !errors.Is(err, errFolderLinkJoin) || joined != 0 {
		t.Fatalf("joined %d, err %v", joined, err)
	}
	join.err = nil
	if joined, err := manager.joinFolderLink(t.Context(), join, "FixtureFolder", []string{"channel:81"}, func() bool { return true }); err != nil || joined != 1 {
		t.Fatalf("twin: joined %d, err %v", joined, err)
	}
}

// TestFolderLinkRetiredRequestWritesNothing: the current() guard is consulted
// before the join, so a retired dialog cannot subscribe the account.
func TestFolderLinkRetiredRequestWritesNothing(t *testing.T) {
	join := &folderJoinFixture{t: t}
	current := false
	if joined, err := seededManager(t).joinFolderLink(t.Context(), join, "FixtureFolder",
		[]string{"channel:81"}, func() bool { return current }); err == nil || joined != 0 || join.joins != 0 {
		t.Fatalf("retired request joined %d with %d rpcs, err %v", joined, join.joins, err)
	}
	current = true
	if _, err := seededManager(t).joinFolderLink(t.Context(), join, "FixtureFolder",
		[]string{"channel:81"}, func() bool { return current }); err != nil || join.joins != 1 {
		t.Fatalf("twin after retirement: %d rpcs, err %v", join.joins, err)
	}
}
