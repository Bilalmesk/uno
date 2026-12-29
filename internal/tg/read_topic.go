package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
)

// A forum topic is a message thread, and Telegram keeps a thread's read state
// apart from the chat's. messages.readDiscussion{peer, msg_id, read_max_id}
// moves that topic's own read position; the ordinary channel read carries no
// thread at all and marks the whole forum read up to the id it is given.
//
// The two are alternatives on one branch and never both: reading a topic sends
// this call and not channels.readHistory. That is only correct because Uno has
// no "view the forum as one history" mode - in that mode there is no topic view
// and the ordinary channel read is the right call. If such a mode is ever added,
// this branch has to be keyed on it, or it becomes the defect it fixes.

// topicMarkReadRPC is the one call marking a topic read makes. It is named
// apart from topicReadRPC in forum_history.go, which is the call that pages a
// topic's history: both are about a topic and they are not the same request.
type topicMarkReadRPC interface {
	MessagesReadDiscussion(context.Context, *tg.MessagesReadDiscussionRequest) (bool, error)
}

// readTopicHistory marks one topic read up to maxID. root is the message that
// started the thread, which is the id Telegram knows the topic by.
func readTopicHistory(ctx context.Context, api topicMarkReadRPC, peer tg.InputPeerClass, root, maxID int) error {
	if root <= 0 || root > 1<<31-1 {
		return errors.New("a positive topic id is required")
	}
	if maxID <= 0 || maxID > 1<<31-1 {
		return errors.New("a positive Telegram message ID is required")
	}
	accepted, err := api.MessagesReadDiscussion(ctx, &tg.MessagesReadDiscussionRequest{
		Peer: peer, MsgID: root, ReadMaxID: maxID,
	})
	return dialogActionAccepted(accepted, err)
}

// MarkReadTopic reports one topic of a forum as read up to maxID. It is the
// topic counterpart of MarkRead, and it deliberately does not touch the chat's
// own read marker: that marker belongs to the whole forum, and moving it from a
// topic view is what clears every other topic's badge on the server while the
// topic on screen stays unread.
//
// Ghost mode's hidden read stays local and sends Telegram nothing. Uno keeps no
// per-topic read state of its own, so there is nothing local to move either: the
// topic list keeps the numbers Telegram has, which is what hiding a read means.
func (m *Manager) MarkReadTopic(ctx context.Context, peerKey string, root, maxID int) error {
	if root <= 0 || root > 1<<31-1 || maxID <= 0 || maxID > 1<<31-1 {
		return errors.New("invalid Telegram read marker")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if m.Ghost().HideRead {
		return nil
	}
	client, current := m.linkReadSession(ctx)
	if client == nil || !current() {
		return ErrReadOffline
	}
	peer, err := m.messagePeer(peerKey)
	if err != nil {
		return err
	}
	if !current() {
		return ErrReadOffline
	}
	if err := readTopicHistory(ctx, client.API(), peer, root, maxID); err != nil {
		return humanError(err)
	}
	if !current() {
		return ErrReadOffline
	}
	// The badge is drawn from Telegram's own topic list, so the page is told
	// which topic moved rather than handed a count this side worked out.
	if m.hub != nil {
		m.hub.Publish(Event{Type: "topic_read", Data: map[string]any{
			"peer_key": peerKey, "topic": root, "read_inbox": maxID,
		}})
	}
	return nil
}

// applyTopicReadInbox is what a topic read from another device means here. The
// update names the thread it moved in TopMsgID, so the chat's own marker is not
// what changed and must not be moved: doing that would clear a badge the server
// still holds. Uno keeps no per-topic cursor of its own - the topic list is
// Telegram's own answer - so the page is told which topic moved and redraws
// from it, which is what makes this apply rather than acknowledge and forget.
func (m *Manager) applyTopicReadInbox(update *tg.UpdateReadHistoryInbox) error {
	if update == nil || update.TopMsgID == 0 {
		return nil
	}
	key, ok := PeerKey(update.Peer)
	if !ok {
		return nil
	}
	if m.hub != nil {
		m.hub.Publish(Event{Type: "topic_read", Data: map[string]any{
			"peer_key": key, "topic": update.TopMsgID,
			"read_inbox": update.MaxID, "unread": update.StillUnreadCount,
		}})
	}
	return nil
}
