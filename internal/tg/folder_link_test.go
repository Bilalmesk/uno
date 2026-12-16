package tg

import (
	"reflect"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// The preview dialog names the chats Telegram listed with the invite. The order
// is the invite's, users and groups keep their real names, and a peer without
// an entity still gets a stable row instead of vanishing from the dialog.
func TestFolderLinkPeersKeepInviteOrderAndUseTelegramNames(t *testing.T) {
	chats := []tg.ChatClass{
		&tg.Channel{ID: 20, Title: "Cinema", Megagroup: true},
		&tg.Channel{ID: 10, Title: "News"},
	}
	users := []tg.UserClass{
		&tg.User{ID: 5, FirstName: "Lina", LastName: "B."},
	}
	peers := []tg.PeerClass{
		&tg.PeerChannel{ChannelID: 10},
		&tg.PeerUser{UserID: 5},
		&tg.PeerChannel{ChannelID: 20},
		&tg.PeerChannel{ChannelID: 99},
	}
	got := folderLinkPeers(peers, chats, users, false)
	want := []FolderLinkPeer{
		{Key: "channel:10", Title: "News", Kind: store.KindChannel},
		{Key: "user:5", Title: "Lina B.", Kind: store.KindUser},
		{Key: "channel:20", Title: "Cinema", Kind: store.KindChannel, Group: true},
		{Key: "channel:99", Title: "channel:99"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("folderLinkPeers = %#v, want %#v", got, want)
	}

	already := folderLinkPeers(peers[:1], chats, nil, true)
	if len(already) != 1 || !already[0].Already || already[0].Title != "News" {
		t.Fatalf("already-joined peers = %#v, want one Joined row named News", already)
	}
}
