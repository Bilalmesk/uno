package tg

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type usernameRouteFixture struct {
	t             *testing.T
	username      string
	resolved      *tg.ContactsResolvedPeer
	resolves      int
	latest        int
	retire        func()
	lastHistory   *tg.MessagesGetHistoryRequest
	historyReply  []tg.MessageClass
	retireHistory func()
}

func (f *usernameRouteFixture) ContactsResolveUsername(_ context.Context, req *tg.ContactsResolveUsernameRequest) (*tg.ContactsResolvedPeer, error) {
	f.t.Helper()
	f.resolves++
	if req.Username != f.username {
		f.t.Fatal("wrong exact username")
	}
	if f.retire != nil {
		f.retire()
	}
	return f.resolved, nil
}

func (f *usernameRouteFixture) MessagesGetHistory(_ context.Context, req *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error) {
	f.latest++
	f.lastHistory = req
	if f.retireHistory != nil {
		f.retireHistory()
	}
	return &tg.MessagesChannelMessages{Messages: f.historyReply}, nil
}

func TestUsernameLinkDoesNotConfuseUsersWithChannels(t *testing.T) {
	for _, tc := range []struct {
		name, url string
		peer      tg.PeerClass
		post      int
		key       string
		start     string
		invalid   bool
	}{
		{"user", "https://t.me/fixture_user", &tg.PeerUser{UserID: 7}, 0, "user:7", "", false},
		{"numbered link cannot target a user", "https://t.me/fixture_user/317", &tg.PeerUser{UserID: 7}, 0, "", "", true},
		{"user with unrelated channel", "https://t.me/fixture_user", &tg.PeerUser{UserID: 7}, 0, "user:7", "", false},
		{"bot start", "https://t.me/fixture_bot?start=synthetic_token", &tg.PeerUser{UserID: 8}, 0, "user:8", "synthetic_token", false},
		{"latest channel", "https://t.me/fixture_news", &tg.PeerChannel{ChannelID: 51}, 0, "channel:51", "", false},
		{"exact channel is not first", "https://t.me/fixture_news", &tg.PeerChannel{ChannelID: 51}, 0, "channel:51", "", false},
		{"exact channel post", "https://t.me/fixture_news/317", &tg.PeerChannel{ChannelID: 51}, 317, "channel:51", "", false},
		{"resolved channel missing", "https://t.me/fixture_news", &tg.PeerChannel{ChannelID: 901}, 0, "", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := publicChannelManager(t)
			link := ParseLinkEx(tc.url)
			f := &usernameRouteFixture{t: t, username: link.Username, resolved: &tg.ContactsResolvedPeer{
				Peer: tc.peer,
				Users: []tg.UserClass{&tg.User{ID: 20, AccessHash: 1080, FirstName: "Unrelated"},
					&tg.User{ID: 7, AccessHash: 170, FirstName: "Ordinary"}, &tg.User{ID: 8, AccessHash: 180, FirstName: "Fixture bot", Bot: true}},
				Chats: []tg.ChatClass{&tg.Channel{ID: 61, AccessHash: 610}, &tg.Channel{ID: 51, AccessHash: 510, Left: true}},
			}}
			switch tc.name {
			case "user", "bot start":
				f.resolved.Chats = nil
			case "latest channel", "exact channel post":
				f.resolved.Chats[0], f.resolved.Chats[1] = f.resolved.Chats[1], f.resolved.Chats[0]
			}
			key, post, canJoin, err := m.openUsernameLink(t.Context(), f, link, func() bool { return true })
			if tc.invalid {
				if err == nil || key != "" {
					t.Fatalf("mismatched peer opened: %s %v", key, err)
				}
			} else if err != nil || key != tc.key || post != tc.post {
				t.Fatalf("route = %s/%d, want %s/%d: %v", key, post, tc.key, tc.post, err)
			}
			if _, channel := tc.peer.(*tg.PeerChannel); !tc.invalid && canJoin != channel {
				t.Fatalf("Join availability = %v for %s", canJoin, tc.key)
			}
			if f.resolves != 1 || f.latest != 0 {
				t.Fatalf("wanted resolve once and no history prefetch, got %d/%d", f.resolves, f.latest)
			}
			if _, err := m.st.GetPeer("user:20"); err == nil {
				t.Fatal("unrelated user cached")
			}
			if _, err := m.st.GetPeer("channel:61"); err == nil {
				t.Fatal("wrong channel cached")
			}
			if tc.invalid {
				return
			}
			peer, err := m.st.GetPeer(tc.key)
			if err != nil || peer.ID <= 0 || peer.AccessHash == 0 {
				t.Fatalf("exact target missing from cache: %+v, %v", peer, err)
			}
			if tc.start != "" {
				if link.Start == nil || *link.Start != tc.start || !peer.Bot {
					t.Fatal("bot identity or Start payload did not survive normal resolution")
				}
				api := &linkedBotFixture{}
				token, err := m.prepareLinkedBot(api, key, *link.Start)
				if err != nil || token == "" {
					t.Fatalf("explicit Start could not prepare an opaque attempt: %v", err)
				}
				attempt := m.botStarts.items["link:"+token]
				if attempt == nil || attempt.peer != key || attempt.param != tc.start || attempt.sent {
					t.Fatal("resolving the bot must not send the payload")
				}
			}
		})
	}
}

func TestUsernameLinkDoesNotCacheAResolutionAfterRetirement(t *testing.T) {
	m := publicChannelManager(t)
	live := true
	f := &usernameRouteFixture{t: t, username: "fixture_user", retire: func() { live = false }, resolved: &tg.ContactsResolvedPeer{
		Peer: &tg.PeerUser{UserID: 7}, Users: []tg.UserClass{&tg.User{ID: 7, AccessHash: 170}},
	}}
	if key, _, _, err := m.openUsernameLink(t.Context(), f, ParseLinkEx("https://t.me/fixture_user"), func() bool { return live }); err == nil || key != "" {
		t.Fatalf("retired link opened %q: %v", key, err)
	}
	if _, err := m.st.GetPeer("user:7"); err == nil || f.latest != 0 {
		t.Fatal("retired link cached peer or read history")
	}
}

func TestResolvedPublicChannelReadsOnlyTheRequestedHistory(t *testing.T) {
	for _, tc := range []struct {
		name, url          string
		offset, add, limit int
	}{
		{"latest", "https://t.me/fixture_news", 0, 0, 50},
		{"exact", "https://t.me/fixture_news/317", 317, -20, 41},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := publicChannelManager(t)
			live := true
			f := &usernameRouteFixture{t: t, username: "fixture_news", resolved: &tg.ContactsResolvedPeer{
				Peer: &tg.PeerChannel{ChannelID: 51}, Chats: []tg.ChatClass{&tg.Channel{ID: 51, AccessHash: 510, Left: true}},
			}, historyReply: []tg.MessageClass{
				&tg.Message{ID: 317, Date: 1700000000, PeerID: &tg.PeerChannel{ChannelID: 78}, Message: "WRONG-PEER"},
				&tg.Message{ID: 317, Date: 1700000000, PeerID: &tg.PeerChannel{ChannelID: 51}, Message: "Exact fixture"},
			}}
			key, post, offer, err := m.openUsernameLink(t.Context(), f, ParseLinkEx(tc.url), func() bool { return live })
			if err != nil || key != "channel:51" || post != tc.offset || !offer || f.latest != 0 {
				t.Fatalf("unexpected resolution before history: %s/%d join=%v calls=%d: %v", key, post, offer, f.latest, err)
			}
			var history []store.Message
			if post == 0 {
				var page MessagePage
				page, err = m.readMessagePage(t.Context(), f, key, 0, 50, func() bool { return live })
				history = page.Messages
			} else {
				history, err = m.historyAroundPage(t.Context(), f, key, post, func() bool { return live })
			}
			if err != nil || len(history) != 1 || history[0].Text != "Exact fixture" || f.latest != 1 {
				t.Fatalf("unexpected one exact history result: %+v, reads=%d: %v", history, f.latest, err)
			}
			req := f.lastHistory
			p, ok := req.Peer.(*tg.InputPeerChannel)
			if !ok || p.ChannelID != 51 || p.AccessHash != 510 || req.OffsetID != tc.offset || req.AddOffset != tc.add || req.Limit != tc.limit {
				t.Fatalf("wrong history request: %+v", req)
			}
			if err := m.st.RequireDialog(t.Context(), key); !errors.Is(err, sql.ErrNoRows) {
				t.Fatalf("a read added a membership or dialog: %v", err)
			}
			f.historyReply = []tg.MessageClass{&tg.Message{ID: 999, Date: 1700000000, PeerID: &tg.PeerChannel{ChannelID: 51}, Message: "STALE"}}
			f.retireHistory = func() { live = false }
			if _, err := m.readMessagePage(t.Context(), f, key, 0, 50, func() bool { return live }); !errors.Is(err, errStaleLinkRead) {
				t.Fatalf("retired history read published a result: %v", err)
			}
			if _, err := m.st.GetMessage(key, 999); err == nil {
				t.Fatal("retired read changed the history")
			}
		})
	}
}

func TestChannelJoinPreviewDoesNotTreatAResolvablePeerAsMembership(t *testing.T) {
	m := publicChannelManager(t)
	raw := &tg.Channel{ID: 51, AccessHash: 511}
	f := &usernameRouteFixture{t: t, username: "fixture_news", resolved: &tg.ContactsResolvedPeer{
		Peer: &tg.PeerChannel{ChannelID: 51}, Chats: []tg.ChatClass{raw},
	}}
	open := func(want bool) {
		t.Helper()
		_, _, offer, err := m.openUsernameLink(t.Context(), f, ParseLinkEx("https://t.me/fixture_news"), func() bool { return true })
		if err != nil || offer != want {
			t.Fatalf("Join availability=%v want %v: %v", offer, want, err)
		}
	}
	open(false) // no cached dialog does not overrule Telegram
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: "channel:51"}); err != nil {
		t.Fatal(err)
	}
	open(false)
	raw.Left = true
	open(true)
	if f.latest != 0 {
		t.Fatal("membership choices shouldn't prefetch history")
	}
}
