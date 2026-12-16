package tg

import (
	"context"
	"errors"
	"strings"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// A t.me/addlist/<slug> link is a chat-folder invite: it names a folder and the
// chats that come with it. Opening one must never subscribe the account to
// anything, so the read and the join are two functions over two interfaces, and
// only the join interface has a method that can add a chat.
//
// That split is the whole design. The open path can resolve a folder link and
// list what it carries; it cannot join, because nothing it can call joins. The
// button is what joins, and it joins only the chats that were ticked.
type chatlistReadRPC interface {
	ChatlistsCheckChatlistInvite(context.Context, string) (tg.ChatlistsChatlistInviteClass, error)
}

type chatlistJoinRPC interface {
	ChatlistsJoinChatlistInvite(context.Context, *tg.ChatlistsJoinChatlistInviteRequest) (tg.UpdatesClass, error)
}

// FolderLinkChat is one row of the Add Folder dialog: a chat the folder carries,
// named and counted the way the window lists it.
type FolderLinkChat struct {
	Peer        string `json:"peer"`
	Title       string `json:"title"`
	Kind        string `json:"kind"` // group, channel, user
	Subscribers int    `json:"subscribers"`
	Joined      bool   `json:"joined,omitempty"`
}

// FolderLinkPreview is what the dialog needs before anything is joined: the
// folder's own name, and the chats it would add.
type FolderLinkPreview struct {
	Title    string           `json:"title"`
	Slug     string           `json:"slug"`
	Chats    []FolderLinkChat `json:"chats"`
	Eligible []string         `json:"eligible"`
	Already  bool             `json:"already"`
	FilterID int              `json:"filter_id,omitempty"`

	// Never serialize Telegram access hashes or store preview peers in the
	// account's chat cache. The confirming request gets its own fresh map.
	inputs map[string]tg.InputPeerClass
}

var (
	errFolderLinkRead = errors.New("Telegram could not read this folder link.")
	errFolderLinkGone = errors.New("This folder link is not available any more.")
	errFolderLinkJoin = errors.New("Telegram did not accept adding this folder.")
)

// readFolderLink resolves a folder link without joining anything. It has no
// join method to call: the interface it is handed cannot subscribe an account.
func (m *Manager) readFolderLink(ctx context.Context, rpc chatlistReadRPC, slug string,
	current func() bool) (FolderLinkPreview, error) {
	empty := FolderLinkPreview{}
	if !linkToken.MatchString(slug) {
		return empty, errFolderLinkGone
	}
	if !folderLinkCurrent(ctx, current) {
		return empty, errFolderLinkRead
	}
	invite, err := rpc.ChatlistsCheckChatlistInvite(ctx, slug)
	if !folderLinkCurrent(ctx, current) {
		return empty, errFolderLinkRead
	}
	if err != nil {
		return empty, folderLinkError(err, errFolderLinkRead)
	}
	switch v := invite.(type) {
	case *tg.ChatlistsChatlistInvite:
		if v == nil {
			return empty, errFolderLinkRead
		}
		preview := FolderLinkPreview{Title: strings.TrimSpace(v.Title.Text), Slug: slug}
		if preview.Title == "" {
			preview.Title = "Chat folder"
		}
		preview.setFolderLinkRows(v.Peers, nil, v.Chats, v.Users)
		if len(preview.Chats) == 0 {
			// A folder link with nothing left to join is a refusal, not an empty
			// dialog: there is nothing for the button to add.
			return empty, errFolderLinkGone
		}
		return preview, nil
	case *tg.ChatlistsChatlistInviteAlready:
		if v == nil || v.FilterID <= 0 {
			return empty, errFolderLinkRead
		}
		title := "Chat folder"
		if m.st != nil {
			if folders, err := m.st.ChatFolders(); err == nil {
				for _, folder := range folders.Filters {
					if folder.ID == v.FilterID && strings.TrimSpace(folder.Title) != "" {
						title = strings.TrimSpace(folder.Title)
						break
					}
				}
			}
		}
		preview := FolderLinkPreview{Title: title, Slug: slug, Already: true, FilterID: v.FilterID}
		preview.setFolderLinkRows(v.MissingPeers, v.AlreadyPeers, v.Chats, v.Users)
		return preview, nil
	}
	return empty, errFolderLinkGone
}

// joinFolderLink adds the folder and subscribes to exactly the chats that were
// selected. An empty selection is a no-op: no request, nothing joined.
func joinFolderLink(ctx context.Context, rpc chatlistJoinRPC, slug string, selected []string,
	inputs map[string]tg.InputPeerClass, current func() bool) (int, error) {
	if !linkToken.MatchString(slug) {
		return 0, errFolderLinkGone
	}
	keys := folderLinkSelection(selected)
	if len(keys) == 0 {
		return 0, nil
	}
	if !folderLinkCurrent(ctx, current) {
		return 0, errFolderLinkJoin
	}
	peers := make([]tg.InputPeerClass, 0, len(keys))
	for _, key := range keys {
		if input := inputs[key]; input != nil {
			peers = append(peers, input)
		}
	}
	if len(peers) == 0 {
		return 0, nil // Removed, already joined, unavailable, or never offered.
	}
	if !folderLinkCurrent(ctx, current) {
		return 0, errFolderLinkJoin
	}
	result, err := rpc.ChatlistsJoinChatlistInvite(ctx, &tg.ChatlistsJoinChatlistInviteRequest{
		Slug: slug, Peers: peers,
	})
	if !folderLinkCurrent(ctx, current) {
		return 0, errFolderLinkJoin
	}
	if err != nil {
		return 0, folderLinkError(err, errFolderLinkJoin)
	}
	if result == nil {
		return 0, errFolderLinkJoin
	}
	return len(peers), nil
}

// JoinFolderLink is the button. It re-reads the link first and joins only chats
// that the link still carries, so a dialog left open while the folder changed
// cannot join something that was never shown.
func (m *Manager) JoinFolderLink(ctx context.Context, slug string, selected []string) (int, error) {
	if !linkToken.MatchString(slug) {
		return 0, errFolderLinkGone
	}
	if len(folderLinkSelection(selected)) == 0 {
		return 0, nil
	}
	m.mu.Lock()
	client, self := m.client, m.self
	m.mu.Unlock()
	if client == nil || self == nil {
		return 0, errFolderLinkRead
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && m.client == client && m.self == self && self.ID > 0 && m.state == StateReady && m.logoutCleanup == 0
	}
	preview, err := m.readFolderLink(ctx, client.API(), slug, current)
	if err != nil {
		return 0, err
	}
	joined, err := joinFolderLink(ctx, client.API(), slug, selected, preview.inputs, current)
	if err != nil {
		return 0, err
	}
	if joined > 0 {
		if err := m.SyncDialogs(ctx); err == nil && m.hub != nil {
			m.hub.Publish(Event{Type: "dialogs"})
		}
	}
	return joined, nil
}

// PreviewFolderLink is the open path: read only, and it cannot join.
func (m *Manager) PreviewFolderLink(ctx context.Context, slug string) (FolderLinkPreview, error) {
	m.mu.Lock()
	client, self := m.client, m.self
	m.mu.Unlock()
	if client == nil || self == nil {
		return FolderLinkPreview{}, errFolderLinkRead
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && m.client == client && m.self == self && self.ID > 0 && m.state == StateReady && m.logoutCleanup == 0
	}
	return m.readFolderLink(ctx, client.API(), slug, current)
}

func folderLinkCurrent(ctx context.Context, current func() bool) bool {
	if ctx.Err() != nil {
		return false
	}
	return current == nil || current()
}

func folderLinkError(err, fallback error) error {
	switch {
	case errors.Is(err, errFolderLinkGone):
		return errFolderLinkGone
	case tgerr.Is(err, "CHATLISTS_TOO_MUCH", "FOLDER_ID_INVALID", "FILTER_ID_INVALID",
		"INVITE_SLUG_EXPIRED", "INVITE_SLUG_INVALID", "INVITE_SLUG_EMPTY"):
		return errFolderLinkGone
	}
	return fallback
}

func folderLinkSelection(selected []string) []string {
	seen := make(map[string]bool, len(selected))
	out := make([]string, 0, len(selected))
	for _, key := range selected {
		kind, _, ok := strings.Cut(key, ":")
		if !ok || (kind != "channel" && kind != "chat" && kind != "user") || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, key)
	}
	return out
}

// The generated peer interface can hold a nil pointer in incomplete fixtures.
func folderInvitePeerKey(peer tg.PeerClass) (string, bool) {
	switch v := peer.(type) {
	case *tg.PeerChannel:
		if v == nil || v.ChannelID <= 0 {
			return "", false
		}
	case *tg.PeerChat:
		if v == nil || v.ChatID <= 0 {
			return "", false
		}
	case *tg.PeerUser:
		if v == nil || v.UserID <= 0 {
			return "", false
		}
	}
	return PeerKey(peer)
}

// folderLinkChats describes the folder's chats in the order Telegram listed
// them, so the dialog's rows match the link rather than a map's order.
func folderLinkChats(peers []tg.PeerClass, chats []tg.ChatClass, users []tg.UserClass) []FolderLinkChat {
	type row struct {
		title string
		kind  string
		count int
	}
	index := make(map[string]row, len(chats)+len(users))
	for _, chat := range chats {
		switch v := chat.(type) {
		case *tg.Channel:
			if v == nil || v.ID == 0 {
				continue
			}
			kind := "channel"
			if v.Megagroup || v.Gigagroup {
				kind = "group"
			}
			index[channelKey(v)] = row{title: strings.TrimSpace(v.Title), kind: kind, count: v.ParticipantsCount}
		case *tg.Chat:
			if v == nil || v.ID == 0 {
				continue
			}
			key, ok := PeerKey(&tg.PeerChat{ChatID: v.ID})
			if !ok {
				continue
			}
			index[key] = row{title: strings.TrimSpace(v.Title), kind: "group", count: v.ParticipantsCount}
		}
	}
	for _, user := range users {
		v, ok := user.(*tg.User)
		if !ok || v == nil || v.ID == 0 {
			continue
		}
		key, ok := PeerKey(&tg.PeerUser{UserID: v.ID})
		if !ok {
			continue
		}
		name := strings.TrimSpace(v.FirstName + " " + v.LastName)
		if name == "" {
			name = strings.TrimSpace(v.Username)
		}
		index[key] = row{title: name, kind: "user"}
	}
	out := make([]FolderLinkChat, 0, len(peers))
	for _, peer := range peers {
		key, ok := folderInvitePeerKey(peer)
		if !ok {
			continue
		}
		entry, ok := index[key]
		if !ok || entry.title == "" {
			continue
		}
		out = append(out, FolderLinkChat{Peer: key, Title: entry.title, Kind: entry.kind, Subscribers: entry.count})
	}
	return out
}

// Use only exact, full entities in the just-checked invite. A cached peer
// record cannot substitute for an unavailable or removed invite entry.
func (p *FolderLinkPreview) setFolderLinkRows(available, already []tg.PeerClass, chats []tg.ChatClass, users []tg.UserClass) {
	p.Chats = make([]FolderLinkChat, 0, len(available)+len(already))
	p.Eligible = make([]string, 0, len(available))
	p.inputs = make(map[string]tg.InputPeerClass, len(available))
	supplied := make(map[string]tg.InputPeerClass, len(chats)+len(users))
	for _, chat := range chats {
		switch v := chat.(type) {
		case *tg.Channel:
			if v != nil && v.ID > 0 && !v.Min && v.AccessHash != 0 {
				supplied[channelKey(v)] = &tg.InputPeerChannel{ChannelID: v.ID, AccessHash: v.AccessHash}
			}
		case *tg.Chat:
			if v != nil && v.ID > 0 && !v.Deactivated {
				key, _ := PeerKey(&tg.PeerChat{ChatID: v.ID})
				supplied[key] = &tg.InputPeerChat{ChatID: v.ID}
			}
		}
	}
	for _, user := range users {
		v, ok := user.(*tg.User)
		if ok && v != nil && v.ID > 0 && !v.Min && !v.Deleted && v.AccessHash != 0 {
			key, _ := PeerKey(&tg.PeerUser{UserID: v.ID})
			supplied[key] = &tg.InputPeerUser{UserID: v.ID, AccessHash: v.AccessHash}
		}
	}

	seen := make(map[string]bool, len(available)+len(already))
	imported := make(map[string]bool, len(already))
	for _, peer := range already {
		if key, ok := folderInvitePeerKey(peer); ok {
			imported[key] = true
		}
	}
	for _, rows := range [][]FolderLinkChat{folderLinkChats(available, chats, users), folderLinkChats(already, chats, users)} {
		for _, row := range rows {
			if seen[row.Peer] {
				continue
			}
			seen[row.Peer] = true
			row.Joined = imported[row.Peer]
			if !row.Joined && supplied[row.Peer] != nil {
				p.Eligible = append(p.Eligible, row.Peer)
				p.inputs[row.Peer] = supplied[row.Peer]
			}
			p.Chats = append(p.Chats, row)
		}
	}
}
