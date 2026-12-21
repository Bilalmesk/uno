package tg

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/diag"
	"uno/internal/dialogoutcome"
	"uno/internal/store"
)

type DialogAction string

const (
	DialogMarkRead   DialogAction = "mark_read"
	DialogMarkUnread DialogAction = "mark_unread"
	DialogArchive    DialogAction = "archive"
	DialogUnarchive  DialogAction = "unarchive"
	DialogPin        DialogAction = "pin"
	DialogUnpin      DialogAction = "unpin"
	DialogMute       DialogAction = "mute"
	DialogUnmute     DialogAction = "unmute"
	DialogClear      DialogAction = "clear_history"
	DialogDelete     DialogAction = "delete"
	DialogLeave      DialogAction = "leave"
)

func (a DialogAction) Valid() bool {
	switch a {
	case DialogMarkRead, DialogMarkUnread, DialogArchive, DialogUnarchive, DialogPin, DialogUnpin,
		DialogMute, DialogUnmute, DialogClear, DialogDelete, DialogLeave:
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
	readHistoryRPC
	MessagesMarkDialogUnread(context.Context, *tg.MessagesMarkDialogUnreadRequest) (bool, error)
	MessagesToggleDialogPin(context.Context, *tg.MessagesToggleDialogPinRequest) (bool, error)
	FoldersEditPeerFolders(context.Context, []tg.InputFolderPeer) (tg.UpdatesClass, error)
	AccountGetNotifySettings(context.Context, tg.InputNotifyPeerClass) (*tg.PeerNotifySettings, error)
	AccountUpdateNotifySettings(context.Context, *tg.AccountUpdateNotifySettingsRequest) (bool, error)
	MessagesDeleteHistory(context.Context, *tg.MessagesDeleteHistoryRequest) (*tg.MessagesAffectedHistory, error)
	ChannelsDeleteHistory(context.Context, *tg.ChannelsDeleteHistoryRequest) (tg.UpdatesClass, error)
	MessagesDeleteChatUser(context.Context, *tg.MessagesDeleteChatUserRequest) (tg.UpdatesClass, error)
	ChannelsLeaveChannel(context.Context, tg.InputChannelClass) (tg.UpdatesClass, error)
	ChannelsGetChannels(context.Context, []tg.InputChannelClass) (tg.MessagesChatsClass, error)
	MessagesGetChats(context.Context, []int64) (tg.MessagesChatsClass, error)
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
	if stored, err := m.st.GetPeer(key); err == nil && stored.Kind == store.KindUser && stored.Self {
		if action == DialogDelete || action == DialogLeave {
			return errors.New("Saved Messages cannot be deleted")
		}
	}
	// Respect the current Ghost setting without even looking up live history.
	if action == DialogMarkRead && m.Ghost().HideRead {
		return m.clearDialogLocally(key)
	}
	if api == nil {
		return ErrDialogOffline
	}
	return m.performDialogAction(ctx, api, key, peer, action)
}

// clearDialogHistory is the local half shared by the two history-clearing
// actions. The server delete has already succeeded, so the cache follows even
// if a subsequent refresh is unavailable.
func (m *Manager) clearDialogHistory(key string) error {
	if err := m.st.ClearDialogHistory(key); err != nil {
		return err
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "dialog_cleared", Data: map[string]any{"peer_key": key}})
	}
	return nil
}

func (m *Manager) performDialogAction(ctx context.Context, api dialogActionRPC, key string, peer tg.InputPeerClass, action DialogAction) error {
	if action == DialogClear {
		return m.clearHistoryOnServer(ctx, api, key, peer)
	}
	if action == DialogDelete || action == DialogLeave {
		return m.removeDialogOnServer(ctx, api, key, peer, action)
	}
	if action == DialogMute || action == DialogUnmute {
		return m.setDialogMuteOnServer(ctx, api, key, peer, action == DialogMute)
	}
	target := &tg.InputDialogPeer{Peer: peer}
	before, err := exactActionDialog(ctx, api, target, key)
	if err != nil {
		// Nothing was sent: there was no confirmed state to change against.
		return dialogoutcome.Unread(humanError(err))
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if action == DialogMarkRead && m.Ghost().HideRead {
		return m.clearDialogLocally(key)
	}
	changed, mutationErr := applyDialogAction(ctx, api, target, before, action)
	if mutationErr != nil && !changed {
		// A lost reply is not a refusal: Telegram may have applied it, and the
		// interface must say so rather than claim nothing happened.
		var lost *errReplyLost
		if errors.As(mutationErr, &lost) {
			return dialogoutcome.Uncertain(humanError(mutationErr))
		}
		// Telegram answered with an error and nothing changed: a refusal, and
		// the reason is what tells a person whether trying again can work.
		return dialogoutcome.Refusal(humanError(mutationErr), mutationErr)
	}
	after := before
	if changed {
		// Even if rereading or caching fails, repaint any authoritative updates
		// already received through the normal Telegram update stream.
		defer m.publishDialogRefresh()
		after, err = exactActionDialog(ctx, api, target, key)
		if err != nil {
			// One bounded read-only confirmation before calling it uncertain:
			// the first read can fail on a transient transport error while the
			// change itself went through, and the answer decides which sentence
			// the person gets.
			if retried, retryErr := exactActionDialog(ctx, api, target, key); retryErr == nil {
				after, err = retried, nil
			}
		}
		if err != nil {
			if mutationErr != nil {
				return dialogoutcome.Uncertain(errors.New("Telegram read the messages, but Uno could not verify the manual unread mark. Refresh before trying again."))
			}
			return dialogoutcome.Uncertain(errors.New("Telegram accepted the action, but Uno could not refresh the chat. Refresh before trying again."))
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
		// Part of the action happened: the answer must not read as a refusal.
		return dialogoutcome.Uncertain(humanError(mutationErr))
	}
	if !dialogActionObserved(before, after, action) {
		return dialogoutcome.Uncertain(errors.New("the refreshed Telegram chat did not confirm that change; try again if still needed"))
	}
	return nil
}

// setDialogMuteOnServer updates only the peer's notification settings, leaving
// the mute timestamp Telegram reports as the confirmed cache value.
func (m *Manager) setDialogMuteOnServer(ctx context.Context, api dialogActionRPC, key string, peer tg.InputPeerClass, mute bool) error {
	target := &tg.InputNotifyPeer{Peer: peer}
	settings := &tg.InputPeerNotifySettings{}
	// Previews are the person's own choice and are left exactly as they are:
	// muting a chat must not switch something on as a side effect.
	if mute {
		settings.SetSilent(true)
		settings.SetMuteUntil(2147483647)
		settings.SetSound(&tg.NotificationSoundDefault{})
	} else {
		settings.SetSilent(false)
		settings.SetMuteUntil(0)
		settings.SetSound(&tg.NotificationSoundDefault{})
	}
	ok, err := api.AccountUpdateNotifySettings(ctx, &tg.AccountUpdateNotifySettingsRequest{Peer: target, Settings: *settings})
	if err != nil {
		return humanError(err)
	}
	if !ok {
		return errors.New("Telegram did not confirm the notification setting")
	}
	after, err := api.AccountGetNotifySettings(ctx, target)
	if err != nil {
		return errors.New("Telegram changed the notifications, but Uno could not verify the new setting. Refresh before trying again.")
	}
	until := muteUntil(*after)
	if !mute && until != nil && *until > 0 {
		return errors.New("Telegram did not confirm that notifications are on; try again if still needed")
	}
	if mute && (until == nil || *until <= 0) {
		return errors.New("Telegram did not confirm the mute; try again if still needed")
	}
	if err := m.st.SetDialogMute(key, until); err != nil {
		return err
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "dialog_meta", Data: map[string]any{"peer_key": key, "mute_until": until}})
		m.publishDialogRefresh()
	}
	return nil
}

// clearHistoryOnServer asks Telegram to clear the chat's history from this
// account's side, then mirrors that in the local cache.
func (m *Manager) clearHistoryOnServer(ctx context.Context, api dialogActionRPC, key string, peer tg.InputPeerClass) error {
	if ch, ok := peer.(*tg.InputPeerChannel); ok {
		if _, err := api.ChannelsDeleteHistory(ctx, &tg.ChannelsDeleteHistoryRequest{
			Channel: &tg.InputChannel{ChannelID: ch.ChannelID, AccessHash: ch.AccessHash},
		}); err != nil {
			return humanError(err)
		}
	} else {
		if _, err := api.MessagesDeleteHistory(ctx, &tg.MessagesDeleteHistoryRequest{
			JustClear: true, Peer: peer,
		}); err != nil {
			return humanError(err)
		}
	}
	return m.clearDialogHistory(key)
}

// dialogOwnership answers whether this account owns the group or channel, and
// which word to use for it. A cached owner flag is enough to refuse, because
// refusing wrongly is recoverable; anything else is confirmed against Telegram
// before the leave, and a check that fails or comes back without the entity
// stops the action rather than letting it through. A leave needs the network
// anyway, so failing closed costs nothing real.
func (m *Manager) dialogOwnership(ctx context.Context, api dialogActionRPC, key string, peer tg.InputPeerClass) (bool, string, error) {
	noun := "group"
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		noun = "channel"
		if stored, err := m.st.GetPeer(key); err == nil {
			if stored.Group {
				noun = "group"
			}
			if stored.Creator {
				return true, noun, nil
			}
		}
		got, err := api.ChannelsGetChannels(ctx, []tg.InputChannelClass{
			&tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash},
		})
		if err != nil {
			return false, noun, errOwnershipUnknown
		}
		for _, raw := range got.GetChats() {
			if c, ok := raw.(*tg.Channel); ok && c.ID == p.ChannelID {
				return c.Creator, noun, nil
			}
		}
		return false, noun, errOwnershipUnknown
	case *tg.InputPeerChat:
		if stored, err := m.st.GetPeer(key); err == nil && stored.Creator {
			return true, noun, nil
		}
		got, err := api.MessagesGetChats(ctx, []int64{p.ChatID})
		if err != nil {
			return false, noun, errOwnershipUnknown
		}
		for _, raw := range got.GetChats() {
			if c, ok := raw.(*tg.Chat); ok && c.ID == p.ChatID {
				return c.Creator, noun, nil
			}
		}
		return false, noun, errOwnershipUnknown
	}
	return false, noun, nil
}

var errOwnershipUnknown = errors.New("Uno could not check who owns this chat, so it will not leave it. Try again in a moment.")

// removeDialogOnServer removes the conversation from this account. Saved
// Messages has no server conversation to remove, so it is refused instead of
// pretending the chat was deleted. Channels and supergroups are left through
// channels.leaveChannel; a private chat is cleared without revoke, because
// deleting a chat from the list is a change to this account and must not
// remove the other person's copy; a basic group first removes this account with
// messages.deleteChatUser and then clears the history as Telegram's own clients
// do. Nothing is removed from the cache unless the server confirmed the call.
func (m *Manager) removeDialogOnServer(ctx context.Context, api dialogActionRPC, key string, peer tg.InputPeerClass, action DialogAction) error {
	// The owner cannot leave without naming a successor, and that decision is
	// made from Telegram's own answer rather than from the cache: a cached flag
	// can be missing after an upgrade or after a peer write that did not carry
	// it, and leaving is not something to get wrong in that direction.
	owned, noun, err := m.dialogOwnership(ctx, api, key, peer)
	if err != nil {
		return err
	}
	if owned {
		return fmt.Errorf("You own this %s, so leaving it would leave it without an owner. Appoint another admin first.", noun)
	}
	switch p := peer.(type) {
	case *tg.InputPeerSelf:
		return errors.New("Saved Messages cannot be deleted")
	case *tg.InputPeerChannel:
		if _, err := api.ChannelsLeaveChannel(ctx, &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}); err != nil {
			return humanError(err)
		}
		// Telegram's own clients clear a left channel's history for this
		// account, the same way leaving a basic group does. The leave has
		// already happened and is what was asked for, so a refused clear is
		// logged rather than reported as a failed leave: telling the reader the
		// leave failed when it did not is worse than a history that stays.
		if _, err := api.ChannelsDeleteHistory(ctx, &tg.ChannelsDeleteHistoryRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash},
		}); err != nil {
			diag.LogError(fmt.Sprintf("uno: left %s but Telegram did not clear its history", key), err)
		}
	case *tg.InputPeerUser:
		if action == DialogLeave {
			return errors.New("this chat cannot be left")
		}
		// Clear, never revoke: this row is "delete chat", which removes the
		// conversation from this account. Revoking would delete the other
		// person's copy under a label that does not say so.
		if _, err := api.MessagesDeleteHistory(ctx, &tg.MessagesDeleteHistoryRequest{
			Peer: peer, JustClear: true,
		}); err != nil {
			return humanError(err)
		}
	case *tg.InputPeerChat:
		if _, err := api.MessagesDeleteChatUser(ctx, &tg.MessagesDeleteChatUserRequest{
			ChatID: p.ChatID, UserID: &tg.InputUserSelf{},
		}); err != nil {
			return humanError(err)
		}
		if _, err := api.MessagesDeleteHistory(ctx, &tg.MessagesDeleteHistoryRequest{
			Peer: peer, JustClear: true,
		}); err != nil {
			return humanError(err)
		}
	default:
		return ErrDialogNotFound
	}
	if err := m.st.DeleteDialog(key); err != nil {
		return err
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "dialog_removed", Data: map[string]any{"peer_key": key}})
		m.publishDialogRefresh()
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
		if err != nil {
			// A named Telegram error is an answer: it refused, and nothing
			// changed. Anything else - a timeout, a dropped connection, a
			// cancelled context after the request went out - is silence, and
			// silence is not a refusal.
			if _, named := tgerr.As(err); named {
				return false, err
			}
			if key, valid := PeerKey(d.Peer); valid {
				if after, readErr := exactActionDialog(ctx, api, target, key); readErr == nil && after.Pinned == pinned {
					return true, nil
				}
			}
			return false, &errReplyLost{err: err}
		}
		err = dialogActionAccepted(ok, err)
		return err == nil, err
	default:
		return false, errors.New("unsupported dialog action")
	}
}

type readHistoryRPC interface {
	MessagesReadHistory(context.Context, *tg.MessagesReadHistoryRequest) (*tg.MessagesAffectedMessages, error)
	ChannelsReadHistory(context.Context, *tg.ChannelsReadHistoryRequest) (bool, error)
}

func readDialogHistory(ctx context.Context, api readHistoryRPC, peer tg.InputPeerClass, maxID int) error {
	if maxID <= 0 || maxID > 1<<31-1 {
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

// errReplyLost says the request was sent and the answer never arrived. It is
// not a refusal: Telegram may have applied it, and the only honest thing to say
// is that Uno does not know. The caller maps it to the uncertain outcome and
// asks once, read-only, whether it landed - it never repeats the mutation.
type errReplyLost struct{ err error }

func (e *errReplyLost) Error() string { return e.err.Error() }
func (e *errReplyLost) Unwrap() error { return e.err }

func dialogActionAccepted(ok bool, err error) error {
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("Telegram did not confirm the chat action")
	}
	return nil
}
