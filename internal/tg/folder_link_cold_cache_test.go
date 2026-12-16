package tg

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

func TestSharedFolderJoinsOnlyCurrentInvitePeersWithoutCache(t *testing.T) {
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	const slug = "ExampleFolder"
	const broadcaster = "channel:51"
	if err := m.st.ReplaceChatFolders(store.ChatFolders{Filters: []store.ChatFolder{
		{ID: 7, Title: "Work notes"},
	}}); err != nil {
		t.Fatal(err)
	}
	entities := []tg.ChatClass{
		&tg.Channel{ID: 51, AccessHash: 5151, Title: "Public notes", Broadcast: true},
		&tg.Channel{ID: 52, AccessHash: 5252, Title: "Project chat", Megagroup: true},
		&tg.Channel{ID: 53, AccessHash: 5353, Title: "Already present", Broadcast: true},
		&tg.Channel{ID: 54, AccessHash: 5454, Title: "Not listed", Broadcast: true},
		&tg.Channel{ID: 55, AccessHash: 5555, Title: "Not usable", Min: true},
	}
	newPeers := []tg.PeerClass{&tg.PeerChannel{ChannelID: 51}, &tg.PeerChannel{ChannelID: 52}, &tg.PeerChannel{ChannelID: 55}, (*tg.PeerChannel)(nil)}
	var response tg.ChatlistsChatlistInviteClass = &tg.ChatlistsChatlistInvite{
		Title: tg.TextWithEntities{Text: "Work notes"}, Peers: newPeers, Chats: entities,
	}
	var readErr error
	var onCheck func()
	var checks, joins int
	var joined []tg.InputPeerClass
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				switch req := in.(type) {
				case *tg.ChatlistsCheckChatlistInviteRequest:
					if req.Slug != slug {
						t.Fatal("wrong synthetic slug")
					}
					checks++
					if onCheck != nil {
						onCheck()
					}
					if readErr != nil {
						return readErr
					}
					out.(*tg.ChatlistsChatlistInviteBox).ChatlistInvite = response
					return nil
				case *tg.ChatlistsJoinChatlistInviteRequest:
					if req.Slug != slug {
						t.Fatal("wrong synthetic slug")
					}
					joins++
					joined = req.Peers
					out.(*tg.UpdatesBox).Updates = &tg.UpdatesTooLong{}
					return nil
				default:
					return errors.New("fixture does not refresh normal dialogs")
				}
			}
		}),
	}})
	ctx := t.Context()
	preview, err := m.PreviewFolderLink(ctx, slug)
	if err != nil || checks != 1 || joins != 0 || preview.Title != "Work notes" {
		t.Fatalf("preview changed Telegram state: %+v %v", preview, err)
	}
	if !slices.Equal(preview.Eligible, []string{"channel:51", "channel:52"}) {
		t.Fatalf("unavailable peer marked eligible: %v", preview.Eligible)
	}
	if _, err := m.st.GetPeer(broadcaster); err == nil {
		t.Fatal("preview wrote unknown peers into the main chat cache")
	}
	if blob, _ := json.Marshal(preview); strings.Contains(string(blob), "5151") {
		t.Fatal("exposed a Telegram access hash to UI")
	}
	// Telegram removed one selected chat since the preview. The fresh input
	// must identify only the matched peer without depending on local cache.
	response.(*tg.ChatlistsChatlistInvite).Peers = []tg.PeerClass{newPeers[0], newPeers[2]}
	got, err := m.JoinFolderLink(ctx, slug, []string{broadcaster, "channel:52", "channel:54", "channel:55", broadcaster})
	if err != nil || got != 1 || joins != 1 || len(joined) != 1 {
		t.Fatalf("cold-cache live selection failed: got %d, %d calls, peers %v, err %v", got, joins, joined, err)
	}
	if peer, ok := joined[0].(*tg.InputPeerChannel); !ok || peer.ChannelID != 51 || peer.AccessHash != 5151 {
		t.Fatalf("did not send the fresh matching input peer: %v", joined[0])
	}
	response = &tg.ChatlistsChatlistInviteAlready{
		FilterID: 7, MissingPeers: []tg.PeerClass{newPeers[1]},
		AlreadyPeers: []tg.PeerClass{&tg.PeerChannel{ChannelID: 53}},
		Chats:        entities,
	}
	preview, err = m.PreviewFolderLink(ctx, slug)
	if err != nil || !preview.Already || preview.Title != "Work notes" || len(preview.Chats) != 2 {
		t.Fatalf("already-imported folder lost the new choice or used a chat name: %+v %v", preview, err)
	}
	if !slices.Equal(preview.Eligible, []string{"channel:52"}) || preview.Chats[0].Joined || !preview.Chats[1].Joined {
		t.Fatalf("wrong already and eligible rows: %+v", preview)
	}
	got, err = m.JoinFolderLink(ctx, slug, []string{"channel:52", "channel:53"})
	if err != nil || got != 1 || joins != 2 || len(joined) != 1 {
		t.Fatalf("update did not join the new choice only: %d %v", got, err)
	}
	if peer, ok := joined[0].(*tg.InputPeerChannel); !ok || peer.ChannelID != 52 || peer.AccessHash != 5252 {
		t.Fatalf("added a different or already joined chat: %+v", joined)
	}
	checked := checks
	if got, err := m.JoinFolderLink(ctx, slug, nil); got != 0 || err != nil || joins != 2 || checks != checked {
		t.Fatalf("an empty selection reached Telegram: %d %v", got, err)
	}
	readErr = tgerr.New(400, "INVITE_SLUG_EXPIRED")
	if _, err := m.JoinFolderLink(ctx, slug, []string{"channel:52"}); !errors.Is(err, errFolderLinkGone) || joins != 2 {
		t.Fatalf("expired link joined or returned the wrong outcome: %v", err)
	}
	readErr = nil
	onCheck = func() { m.self = &Self{ID: 20} }
	if _, err := m.JoinFolderLink(ctx, slug, []string{"channel:52"}); err == nil || joins != 2 {
		t.Fatalf("a retired account reached the write step: %v", err)
	}
}
