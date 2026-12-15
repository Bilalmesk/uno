package tg

import (
	"path/filepath"
	"reflect"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestChatFoldersMapsTelegramOrderRulesAndPeerTypes(t *testing.T) {
	filters := []tg.DialogFilterClass{
		&tg.DialogFilter{ID: 12, Title: tg.TextWithEntities{Text: "العائلة"}, Emoticon: "🏡",
			Contacts: true, NonContacts: true, Groups: true, Broadcasts: true, Bots: true,
			ExcludeMuted: true, ExcludeRead: true, ExcludeArchived: true,
			PinnedPeers:  []tg.InputPeerClass{&tg.InputPeerChannel{ChannelID: 3, AccessHash: 99}, &tg.InputPeerSelf{}},
			IncludePeers: []tg.InputPeerClass{&tg.InputPeerUserFromMessage{UserID: 7}, &tg.InputPeerEmpty{}},
			ExcludePeers: []tg.InputPeerClass{&tg.InputPeerChat{ChatID: 4}},
		},
		&tg.DialogFilterDefault{},
		&tg.DialogFilterChatlist{ID: 20, Title: tg.TextWithEntities{Text: "Shared"},
			IncludePeers: []tg.InputPeerClass{&tg.InputPeerChannelFromMessage{ChannelID: 6}}},
	}
	want := []store.ChatFolder{
		{
			ID: 12, Title: "العائلة", Emoticon: "🏡",
			Contacts: true, NonContacts: true, Groups: true, Broadcasts: true, Bots: true,
			ExcludeMuted: true, ExcludeRead: true, ExcludeArchived: true,
			Pinned: []string{"channel:3", "user:99"}, Include: []string{"user:7"}, Exclude: []string{"chat:4"},
		},
		{ID: 0},
		{ID: 20, Title: "Shared", Include: []string{"channel:6"}},
	}
	if got := chatFolders(filters, 99); !reflect.DeepEqual(got, want) {
		t.Fatalf("folders = %#v; want %#v", got, want)
	}
}

func TestFolderMetadataAndSnapshotSurviveRestartButNotSignOut(t *testing.T) {
	path := filepath.Join(t.TempDir(), "folders.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	m := &Manager{st: st, hub: NewHub()}
	user := &tg.PeerUser{UserID: 24}
	peer := &tg.User{ID: 24, Contact: true, FirstName: "Full"}
	dialog := &tg.Dialog{Peer: user, UnreadMark: true, UnreadMentionsCount: 2, ReadInboxMaxID: 10, TopMessage: 14}
	dialog.SetFolderID(1)
	dialog.NotifySettings.SetMuteUntil(0) // Explicitly unmuted, not an inherited mute.
	if err := m.cacheDialogsPage(&tg.MessagesDialogs{Dialogs: []tg.DialogClass{dialog}, Users: []tg.UserClass{peer}}); err != nil {
		t.Fatal(err)
	}
	m.absorbEntities([]tg.UserClass{&tg.User{ID: 24, Min: true}}, nil)
	want := store.ChatFolders{Filters: []store.ChatFolder{{ID: 10, Title: "Unread", ExcludeRead: true, ExcludeMuted: true}},
		MuteDefault: map[string]int64{"user": 9999}}
	if err := st.ReplaceChatFolders(want); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := st.ChatFolders(); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("restored folders = %#v; error %v", got, err)
	}
	p, err := st.GetPeer("user:24")
	if err != nil || p.Contact == nil || !*p.Contact {
		t.Fatalf("minimal user overwrote contact membership: p=%+v, err=%v", p, err)
	}
	rows, err := st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].Folder != 1 || !rows[0].UnreadMark || rows[0].UnreadMentions != 2 || rows[0].MuteUntil == nil || *rows[0].MuteUntil != 0 {
		t.Fatalf("restored dialog metadata = %+v; error %v", rows, err)
	}
	if err := st.WipeAccount(); err != nil {
		t.Fatal(err)
	}
	if got, err := st.ChatFolders(); err != nil || len(got.Filters) != 0 || len(got.MuteDefault) != 0 {
		t.Fatalf("folder data survived sign-out: %#v; error %v", got, err)
	}
}

func TestDialogMetadataKeepsNewerReadState(t *testing.T) {
	m := dialogPageManager(t)
	if err := m.st.UpsertDialog(store.Dialog{PeerKey: "user:1", Unread: 7, ReadInbox: 30}); err != nil {
		t.Fatal(err)
	}
	if err := m.st.SetDialogReadInbox("user:1", 25, 20); err != nil {
		t.Fatal(err)
	}
	if err := m.st.SetDialogArchive("user:1", 1); err != nil {
		t.Fatal(err)
	}
	if err := m.st.SetDialogUnreadMark("user:1", true); err != nil {
		t.Fatal(err)
	}
	rows, err := m.st.Dialogs()
	if err != nil || len(rows) != 1 || rows[0].ReadInbox != 30 || rows[0].Unread != 7 || rows[0].Folder != 1 || !rows[0].UnreadMark {
		t.Fatalf("dialog = %+v; error %v", rows, err)
	}
}
