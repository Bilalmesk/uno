package tg

import (
	"context"
	"fmt"
	"reflect"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/diag"
	"uno/internal/store"
)

func folderPeerKey(peer tg.InputPeerClass, self int64) string {
	switch p := peer.(type) {
	case *tg.InputPeerUser:
		return fmt.Sprintf("user:%d", p.UserID)
	case *tg.InputPeerUserFromMessage:
		return fmt.Sprintf("user:%d", p.UserID)
	case *tg.InputPeerChat:
		return fmt.Sprintf("chat:%d", p.ChatID)
	case *tg.InputPeerChannel:
		return fmt.Sprintf("channel:%d", p.ChannelID)
	case *tg.InputPeerChannelFromMessage:
		return fmt.Sprintf("channel:%d", p.ChannelID)
	case *tg.InputPeerSelf:
		if self != 0 {
			return fmt.Sprintf("user:%d", self)
		}
	}
	return ""
}

func folderPeerKeys(peers []tg.InputPeerClass, self int64) []string {
	var keys []string
	for _, peer := range peers {
		if key := folderPeerKey(peer, self); key != "" {
			keys = append(keys, key)
		}
	}
	return keys
}

func chatFolders(filters []tg.DialogFilterClass, self int64) []store.ChatFolder {
	out := make([]store.ChatFolder, 0, len(filters))
	for _, f := range filters {
		switch v := f.(type) {
		case *tg.DialogFilter:
			out = append(out, store.ChatFolder{
				ID: v.ID, Title: v.Title.Text, Emoticon: v.Emoticon,
				Contacts: v.Contacts, NonContacts: v.NonContacts, Groups: v.Groups, Broadcasts: v.Broadcasts, Bots: v.Bots,
				ExcludeMuted: v.ExcludeMuted, ExcludeRead: v.ExcludeRead, ExcludeArchived: v.ExcludeArchived,
				Pinned: folderPeerKeys(v.PinnedPeers, self), Include: folderPeerKeys(v.IncludePeers, self), Exclude: folderPeerKeys(v.ExcludePeers, self),
			})
		case *tg.DialogFilterChatlist:
			out = append(out, store.ChatFolder{
				ID: v.ID, Title: v.Title.Text, Emoticon: v.Emoticon,
				Pinned: folderPeerKeys(v.PinnedPeers, self), Include: folderPeerKeys(v.IncludePeers, self),
			})
		case *tg.DialogFilterDefault:
			out = append(out, store.ChatFolder{ID: 0})
		}
	}
	return out
}

// muteUntil turns Telegram's explicit mute timestamp into the cache shape.
func muteUntil(settings tg.PeerNotifySettings) *int64 {
	if until, explicit := settings.GetMuteUntil(); explicit {
		value := int64(until)
		return &value
	}
	return nil // inherit the account's setting for this category
}

// RequestFolderRefresh coalesces multiple folder updates and does not delay
// chat-list loading. Passing the client identity through to the cache write
// prevents a late response from repopulating a signed-out account's cache.
func (m *Manager) requestFolderRefresh() {
	m.mu.Lock()
	client, run := m.client, m.runContext
	if m.state != StateReady || m.self == nil || client == nil || run == nil || run.Err() != nil || m.folderRefresh == client {
		m.mu.Unlock()
		return
	}
	self := m.self.ID
	m.folderRefresh = client
	m.background.Add(1)
	m.mu.Unlock()
	time.AfterFunc(100*time.Millisecond, func() {
		defer m.background.Done()
		m.mu.Lock()
		if m.folderRefresh == client {
			m.folderRefresh = nil
		}
		m.mu.Unlock()
		ctx, cancel := context.WithTimeout(run, 15*time.Second)
		defer cancel()
		if err := m.syncChatFolders(ctx, client, self); err != nil && ctx.Err() == nil {
			diag.LogError("uno: could not refresh Telegram folders", err)
		}
	})
}

func (m *Manager) syncChatFolders(ctx context.Context, client *telegram.Client, self int64) error {
	m.folderSync.Lock()
	defer m.folderSync.Unlock()
	m.mu.Lock()
	current := m.client == client && m.state == StateReady && m.self != nil && m.self.ID == self
	m.mu.Unlock()
	if !current || ctx.Err() != nil {
		return ctx.Err()
	}
	api := client.API()
	response, err := api.MessagesGetDialogFilters(ctx)
	if err != nil {
		return err // Keep the last good snapshot on errors.
	}
	// A valid network response can repair an unreadable local snapshot.
	old, _ := m.st.ChatFolders()
	value := store.ChatFolders{Filters: chatFolders(response.Filters, self)}
	for _, f := range value.Filters {
		if !f.ExcludeMuted {
			continue
		}
		// Defaults are supplemental. Don't hide already-fetched tabs just
		// because a notification setting service is slow or unavailable.
		prefsCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		value.MuteDefault = make(map[string]int64, 3)
		for _, category := range []struct {
			key  string
			peer tg.InputNotifyPeerClass
		}{
			{"user", &tg.InputNotifyUsers{}}, {"group", &tg.InputNotifyChats{}}, {"channel", &tg.InputNotifyBroadcasts{}},
		} {
			prefs, err := api.AccountGetNotifySettings(prefsCtx, category.peer)
			if err == nil {
				value.MuteDefault[category.key] = int64(prefs.MuteUntil)
			} else if cached, ok := old.MuteDefault[category.key]; ok {
				value.MuteDefault[category.key] = cached
			}
		}
		cancel()
		if len(value.MuteDefault) == 0 {
			value.MuteDefault = nil
		}
		break
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.client != client || m.state != StateReady || m.self == nil || m.self.ID != self || ctx.Err() != nil {
		return ctx.Err()
	}
	if reflect.DeepEqual(old, value) {
		return nil
	}
	if err := m.st.ReplaceChatFolders(value); err != nil {
		return err
	}
	m.hub.Publish(Event{Type: "folders"})
	return nil
}

func (m *Manager) folderUpdateHandlers() {
	m.dispatcher.OnDialogFilter(func(context.Context, tg.Entities, *tg.UpdateDialogFilter) error {
		m.requestFolderRefresh()
		return nil
	})
	m.dispatcher.OnDialogFilterOrder(func(context.Context, tg.Entities, *tg.UpdateDialogFilterOrder) error {
		m.requestFolderRefresh()
		return nil
	})
	m.dispatcher.OnDialogFilters(func(context.Context, tg.Entities, *tg.UpdateDialogFilters) error {
		m.requestFolderRefresh()
		return nil
	})
	m.dispatcher.OnNotifySettings(func(_ context.Context, _ tg.Entities, update *tg.UpdateNotifySettings) error {
		switch p := update.Peer.(type) {
		case *tg.NotifyPeer:
			if key, ok := PeerKey(p.Peer); ok {
				until := muteUntil(update.NotifySettings)
				if err := m.st.SetDialogMute(key, until); err != nil {
					return err
				}
				m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{"peer_key": key, "mute_until": until}})
			}
		case *tg.NotifyUsers, *tg.NotifyChats, *tg.NotifyBroadcasts:
			m.requestFolderRefresh()
		}
		return nil
	})
	m.dispatcher.OnFolderPeers(func(_ context.Context, _ tg.Entities, update *tg.UpdateFolderPeers) error {
		for _, p := range update.FolderPeers {
			if key, ok := PeerKey(p.Peer); ok {
				if err := m.st.SetDialogArchive(key, p.FolderID); err != nil {
					return err
				}
				m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{"peer_key": key, "folder": p.FolderID}})
			}
		}
		return nil
	})
	m.dispatcher.OnDialogUnreadMark(func(_ context.Context, _ tg.Entities, update *tg.UpdateDialogUnreadMark) error {
		p, ordinary := update.Peer.(*tg.DialogPeer)
		if !ordinary || update.SavedPeerID != nil {
			return nil
		}
		if key, ok := PeerKey(p.Peer); ok {
			if err := m.st.SetDialogUnreadMark(key, update.Unread); err != nil {
				return err
			}
			m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{"peer_key": key, "unread_mark": update.Unread}})
		}
		return nil
	})
	read := func(peer tg.PeerClass, maxID, unread int) error {
		if key, ok := PeerKey(peer); ok {
			if err := m.st.SetDialogReadInbox(key, maxID, unread); err != nil {
				return err
			}
			m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{"peer_key": key, "read_inbox": maxID, "unread": unread}})
		}
		return nil
	}
	m.dispatcher.OnReadHistoryInbox(func(_ context.Context, _ tg.Entities, update *tg.UpdateReadHistoryInbox) error {
		if update.TopMsgID != 0 {
			return m.applyTopicReadInbox(update)
		}
		return read(update.Peer, update.MaxID, update.StillUnreadCount)
	})
	m.dispatcher.OnReadChannelDiscussionInbox(func(_ context.Context, _ tg.Entities, update *tg.UpdateReadChannelDiscussionInbox) error {
		if m.hub != nil && update.ChannelID > 0 && update.TopMsgID > 1 {
			key, _ := PeerKey(&tg.PeerChannel{ChannelID: update.ChannelID})
			m.hub.Publish(Event{Type: "topic_read", Data: map[string]any{
				"peer_key": key, "topic": update.TopMsgID, "read_inbox": update.ReadMaxID,
			}})
		}
		return nil
	})
	m.dispatcher.OnReadChannelInbox(func(_ context.Context, _ tg.Entities, update *tg.UpdateReadChannelInbox) error {
		return read(&tg.PeerChannel{ChannelID: update.ChannelID}, update.MaxID, update.StillUnreadCount)
	})
}
