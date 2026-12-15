package tg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/gotd/td/tg"
)

type DialogAction string

const (
	DialogMarkRead   DialogAction = "mark_read"
	DialogMarkUnread DialogAction = "mark_unread"
	DialogArchive    DialogAction = "archive"
	DialogUnarchive  DialogAction = "unarchive"
	DialogPin        DialogAction = "pin"
	DialogUnpin      DialogAction = "unpin"
)

func (a DialogAction) Valid() bool {
	switch a {
	case DialogMarkRead, DialogMarkUnread, DialogArchive, DialogUnarchive, DialogPin, DialogUnpin:
		return true
	default:
		return false
	}
}

var (
	ErrDialogNotFound = errors.New("chat is no longer available in this account")
	ErrDialogOffline  = errors.New("connect to Telegram to change this chat")
)

type dialogActionRPC interface {
	MessagesGetPeerDialogs(context.Context, []tg.InputDialogPeerClass) (*tg.MessagesPeerDialogs, error)
	MessagesReadHistory(context.Context, *tg.MessagesReadHistoryRequest) (*tg.MessagesAffectedMessages, error)
	ChannelsReadHistory(context.Context, *tg.ChannelsReadHistoryRequest) (bool, error)
	MessagesMarkDialogUnread(context.Context, *tg.MessagesMarkDialogUnreadRequest) (bool, error)
	MessagesToggleDialogPin(context.Context, *tg.MessagesToggleDialogPinRequest) (bool, error)
	FoldersEditPeerFolders(context.Context, []tg.InputFolderPeer) (tg.UpdatesClass, error)
}

// ActOnDialog is an explicit action on an existing chat in the current account.
// It never guesses history IDs from cached messages or accepts them from the UI.
func (m *Manager) ActOnDialog(ctx context.Context, key string, action DialogAction) error {
	m.mu.Lock()
	var api dialogActionRPC
	if m.state == StateReady && m.client != nil && m.self != nil {
		api = m.client.API()
	}
	m.mu.Unlock()
	return m.actOnDialog(ctx, api, key, action)
}

func (m *Manager) actOnDialog(ctx context.Context, api dialogActionRPC, key string, action DialogAction) error {
	if !action.Valid() {
		return errors.New("unsupported dialog action")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := m.st.RequireDialog(ctx, key); errors.Is(err, sql.ErrNoRows) {
		return ErrDialogNotFound
	} else if err != nil {
		return err
	}
	peer, err := m.inputPeer(key)
	if err != nil || folderPeerKey(peer, 0) != key {
		return ErrDialogNotFound
	}
	// Respect the current Ghost setting without even looking up live history.
	if action == DialogMarkRead && m.Ghost().HideRead {
		return m.clearDialogLocally(key)
	}
	if api == nil {
		return ErrDialogOffline
	}
	target := &tg.InputDialogPeer{Peer: peer}
	before, err := exactActionDialog(ctx, api, target, key)
	if err != nil {
		return humanError(err)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if action == DialogMarkRead && m.Ghost().HideRead {
		return m.clearDialogLocally(key)
	}
	changed, mutationErr := applyDialogAction(ctx, api, target, before, action)
	if mutationErr != nil && !changed {
		return humanError(mutationErr)
	}
	after := before
	if changed {
		// Even if rereading or caching fails, repaint any authoritative updates
		// already received through the normal Telegram update stream.
		defer m.publishDialogRefresh()
		after, err = exactActionDialog(ctx, api, target, key)
		if err != nil {
			if mutationErr != nil {
				return errors.New("Telegram read the messages, but Uno could not verify the manual unread mark. Refresh before trying again.")
			}
			return errors.New("Telegram accepted the action, but Uno could not refresh the chat. Refresh before trying again.")
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// Cache only the confirmed fields relevant to this action; preserve
	// inherited mute settings, mention counts and all custom Telegram folders.
	switch action {
	case DialogMarkRead:
		err = m.st.CacheDialogActionRead(ctx, key, after.TopMessage, after.ReadInboxMaxID, after.UnreadCount, after.UnreadMark)
	case DialogMarkUnread:
		err = m.st.SetDialogUnreadMark(key, after.UnreadMark)
	case DialogArchive, DialogUnarchive, DialogPin, DialogUnpin:
		err = m.st.CacheDialogActionPlacement(ctx, key, after.FolderID, after.Pinned)
	}
	if err != nil {
		return err
	}
	if !changed {
		m.publishDialogRefresh()
	}
	if mutationErr != nil {
		return humanError(mutationErr)
	}
	if !dialogActionObserved(before, after, action) {
		return errors.New("the refreshed Telegram chat did not confirm that change; try again if still needed")
	}
	return nil
}

func dialogActionObserved(before, after *tg.Dialog, action DialogAction) bool {
	switch action {
	case DialogMarkRead:
		// Messages may arrive after the click. The requested range, not
		// necessarily the entire current dialog, must be confirmed read.
		return !after.UnreadMark && (before.UnreadCount == 0 || after.UnreadCount == 0 || after.ReadInboxMaxID >= before.TopMessage)
	case DialogMarkUnread:
		return after.UnreadMark
	case DialogArchive:
		return after.FolderID == 1
	case DialogUnarchive:
		return after.FolderID == 0
	case DialogPin:
		return after.Pinned
	case DialogUnpin:
		return !after.Pinned
	default:
		return false
	}
}

func (m *Manager) clearDialogLocally(key string) error {
	if err := m.st.ClearUnread(key); err != nil {
		return err
	}
	m.publishDialogRefresh()
	return nil
}

func (m *Manager) publishDialogRefresh() {
	if m.hub != nil {
		m.hub.Publish(Event{Type: "dialogs"})
	}
}

// Only accept an authoritative ordinary dialog whose full peer key matches, not
// the first response or a similarly numbered user/channel.
func exactActionDialog(ctx context.Context, api dialogActionRPC, peer *tg.InputDialogPeer, key string) (*tg.Dialog, error) {
	got, err := api.MessagesGetPeerDialogs(ctx, []tg.InputDialogPeerClass{peer})
	if err != nil {
		return nil, err
	}
	if got != nil {
		for _, raw := range got.Dialogs {
			if d, ok := raw.(*tg.Dialog); ok {
				if actual, valid := PeerKey(d.Peer); valid && actual == key {
					return d, nil
				}
			}
		}
	}
	return nil, ErrDialogNotFound
}

func applyDialogAction(ctx context.Context, api dialogActionRPC, target *tg.InputDialogPeer, d *tg.Dialog, action DialogAction) (bool, error) {
	switch action {
	case DialogMarkRead, DialogMarkUnread:
		readHistory := action == DialogMarkRead && d.UnreadCount > 0
		if readHistory {
			if d.TopMessage <= 0 || d.TopMessage <= d.ReadInboxMaxID {
				return false, errors.New("Telegram did not return a newer message to mark as read")
			}
			if err := readDialogHistory(ctx, api, target.Peer, d.TopMessage); err != nil {
				return false, err
			}
		}
		mark := action == DialogMarkUnread
		if d.UnreadMark == mark {
			return readHistory, nil
		}
		if err := ctx.Err(); err != nil {
			return readHistory, err
		}
		ok, err := api.MessagesMarkDialogUnread(ctx, &tg.MessagesMarkDialogUnreadRequest{Peer: target, Unread: mark})
		if err = dialogActionAccepted(ok, err); err != nil && readHistory {
			return true, fmt.Errorf("Telegram read the messages but could not remove the manual unread mark: %w", err)
		}
		return err == nil, err
	case DialogArchive, DialogUnarchive:
		var folder int
		if action == DialogArchive {
			folder = 1
		}
		if d.FolderID == folder {
			return false, nil
		}
		updates, err := api.FoldersEditPeerFolders(ctx, []tg.InputFolderPeer{{Peer: target.Peer, FolderID: folder}})
		err = dialogActionAccepted(updates != nil, err)
		return err == nil, err
	case DialogPin, DialogUnpin:
		pinned := action == DialogPin
		if d.Pinned == pinned {
			return false, nil
		}
		ok, err := api.MessagesToggleDialogPin(ctx, &tg.MessagesToggleDialogPinRequest{Peer: target, Pinned: pinned})
		err = dialogActionAccepted(ok, err)
		return err == nil, err
	default:
		return false, errors.New("unsupported dialog action")
	}
}

func readDialogHistory(ctx context.Context, api dialogActionRPC, peer tg.InputPeerClass, maxID int) error {
	if maxID <= 0 {
		return errors.New("a positive Telegram message ID is required")
	}
	if ch, ok := peer.(*tg.InputPeerChannel); ok {
		accepted, err := api.ChannelsReadHistory(ctx, &tg.ChannelsReadHistoryRequest{
			Channel: &tg.InputChannel{ChannelID: ch.ChannelID, AccessHash: ch.AccessHash}, MaxID: maxID,
		})
		return dialogActionAccepted(accepted, err)
	}
	result, err := api.MessagesReadHistory(ctx, &tg.MessagesReadHistoryRequest{Peer: peer, MaxID: maxID})
	return dialogActionAccepted(result != nil, err)
}

func dialogActionAccepted(ok bool, err error) error {
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("Telegram did not confirm the chat action")
	}
	return nil
}
