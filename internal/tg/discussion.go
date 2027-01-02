package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// A comment count that opens nothing is worse than no count: the number is
// drawn, it looks pressable, and pressing it does nothing. These are the
// answers the count can have, each a sentence the page can show as it stands.
// They are separate values rather than one "failed" because the right thing to
// do differs: no discussion and closed comments are facts about the post, and a
// ban is a fact about the account.
//
// Not being a member of the discussion group is deliberately not one of them.
// messages.getDiscussionMessage is the method that works without joining, so a
// group the account is not in is a group it can still read.
var (
	ErrNoDiscussion      = errors.New("This post has no discussion.")
	ErrCommentsClosed    = errors.New("Comments are closed on this post.")
	ErrDiscussionBanned  = errors.New("This account is banned from the discussion for this post.")
	ErrDiscussionOffline = errors.New("Connect to Telegram before opening the comments.")
)

// DiscussionTarget is where a post's comments live: the chat that holds them,
// as the page's own peer key, and the id the post carries inside that chat.
//
// The two ids are not the same number. A channel post's id counts posts in the
// channel; the discussion group holds its own copy under its own id, and that
// copy is what the history has to land on.
type DiscussionTarget struct {
	PeerKey string `json:"peer"`
	MsgID   int    `json:"id"`
}

// discussionRPC is the one call this needs. messages.getDiscussionMessage is
// the method Telegram documents for reading a post's comments "without actually
// joining the group", which is the case that matters here: the account is
// usually not a member of the discussion it is being shown.
type discussionRPC interface {
	MessagesGetDiscussionMessage(context.Context, *tg.MessagesGetDiscussionMessageRequest) (*tg.MessagesDiscussionMessage, error)
}

// Discussion resolves where a post's comments live, for a signed-in session.
func (m *Manager) Discussion(ctx context.Context, peerKey string, msgID int) (DiscussionTarget, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return DiscussionTarget{}, ErrDiscussionOffline
	}
	return m.discussion(ctx, client.API(), current, peerKey, msgID)
}

// discussion resolves where a post's comments live.
//
// The reply is the only thing that names the destination: the discussion chat
// comes back in it, and the id is the post's copy inside that chat. Nothing is
// inferred from what an earlier post in the same channel said, because a stale
// mapping would send a reader to another post's comments and the mistake would
// look like a working button.
//
// The session is checked again after the call. A reply that arrives after the
// account or the profile has moved on belongs to the session that asked, so its
// chat objects are not absorbed into this one's cache and no target is built
// from it.
func (m *Manager) discussion(ctx context.Context, api discussionRPC, current func() bool, key string, id int) (DiscussionTarget, error) {
	if id <= 0 || id > 1<<31-1 || !current() {
		return DiscussionTarget{}, ErrMessageActionStale
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return DiscussionTarget{}, err
	}
	if !current() {
		return DiscussionTarget{}, ErrMessageActionStale
	}
	result, err := api.MessagesGetDiscussionMessage(ctx, &tg.MessagesGetDiscussionMessageRequest{
		Peer:  peer,
		MsgID: id,
	})
	if err != nil {
		return DiscussionTarget{}, discussionError(err)
	}
	if !current() {
		return DiscussionTarget{}, ErrMessageActionStale
	}
	if result == nil {
		return DiscussionTarget{}, ErrCommentsClosed
	}
	// The reply carries the discussion's channel object, which the page needs
	// anyway to open it: absorbing it here is what gives the history an access
	// hash to read with.
	if m.st != nil && (len(result.Chats) > 0 || len(result.Users) > 0) {
		m.absorbEntities(result.Users, result.Chats)
	}
	// The reply lists the thread newest-first and ends with the post's own copy,
	// the message Telegram auto-forwarded into the discussion. That last row is
	// the landing: taking any other row would open the comments at a reply, and
	// taking the first one would open them at the newest comment.
	if len(result.Messages) == 0 {
		return DiscussionTarget{}, ErrCommentsClosed
	}
	root, ok := result.Messages[len(result.Messages)-1].(*tg.Message)
	if !ok || root == nil || root.ID <= 0 {
		return DiscussionTarget{}, ErrCommentsClosed
	}
	// Telegram's discussion contract names the linked channel as the sender
	// of its automatically forwarded copy: https://core.telegram.org/api/discussion.
	// The sender is root.FromID, not the forward header's original author.
	source, ok := peer.(*tg.InputPeerChannel)
	sender, _ := root.FromID.(*tg.PeerChannel)
	group, _ := root.PeerID.(*tg.PeerChannel)
	if !ok || source == nil || sender == nil || sender.ChannelID != source.ChannelID ||
		group == nil || group.ChannelID <= 0 || group.ChannelID == source.ChannelID {
		return DiscussionTarget{}, ErrCommentsClosed
	}
	if fwd, present := root.GetFwdFrom(); present && !discussionForwardMatches(fwd, source.ChannelID, id) {
		return DiscussionTarget{}, ErrCommentsClosed
	}
	// A reply may also contain the exact channel post. Only that post's
	// messageReplies.channel_id names its linked group (core.telegram.org/api/discussion).
	// The store retains the comment count and flag, not that optional ID.
	for _, item := range result.Messages[:len(result.Messages)-1] {
		post, ok := item.(*tg.Message)
		if !ok || post == nil || post.ID != id {
			continue
		}
		owner, _ := post.PeerID.(*tg.PeerChannel)
		if owner == nil || owner.ChannelID != source.ChannelID {
			continue
		}
		if replies, present := post.GetReplies(); present {
			if linked, known := replies.GetChannelID(); known && linked != group.ChannelID {
				return DiscussionTarget{}, ErrCommentsClosed
			}
		}
	}
	for _, class := range result.Chats {
		if ch, ok := class.(*tg.Channel); ok && ch != nil && ch.ID == group.ChannelID && ch.Megagroup && !ch.Broadcast {
			key, _ := PeerKey(group)
			return DiscussionTarget{PeerKey: key, MsgID: root.ID}, nil
		}
	}
	return DiscussionTarget{}, ErrCommentsClosed
}

// A channel can repost a message from somewhere else. TDLib distinguishes
// forwardInfo.source (last hop, including discussion copies) from .origin:
// https://core.telegram.org/tdlib/docs/classtd_1_1td__api_1_1message_forward_info.html
// Compare IDs only within their own channel. A missing optional field is
// not evidence against a root that already passed the sender/group checks.
func discussionForwardMatches(fwd tg.MessageFwdHeader, channel int64, post int) bool {
	if last, present := fwd.GetSavedFromPeer(); present {
		ch, ok := last.(*tg.PeerChannel)
		// gotd v0.180.0 decodes both fields under flag 4. TDLib's
		// MessageForwardInfo.cpp (61f2c63e, lines 25-30 and 145-162)
		// validates the pair together. An explicit zero is not absence.
		lastPost, _ := fwd.GetSavedFromMsgID()
		return ok && ch != nil && ch.ChannelID == channel && lastPost == post
	}
	originalPost, present := fwd.GetChannelPost()
	if !present {
		return true
	}
	if origin, known := fwd.GetFromID(); known {
		if ch, ok := origin.(*tg.PeerChannel); ok && ch != nil && ch.ChannelID != channel {
			return true // This ID belongs to the original channel, not the pressed one.
		}
	}
	return originalPost == post
}

// discussionError turns Telegram's refusals into those answers. The mapping
// is what the method's documentation supports, not something observed on a
// live account: CHANNEL_INVALID is what a channel with no linked discussion
// answers, and CHANNEL_PRIVATE is what an account that cannot see the group
// gets. Anything else keeps its own error, so a flood wait still counts down
// and a network failure still reads as one.
func discussionError(err error) error {
	switch {
	case tgerr.Is(err, "CHANNEL_INVALID"), tgerr.Is(err, "MSG_ID_INVALID"), tgerr.Is(err, "PEER_ID_INVALID"):
		return ErrNoDiscussion
	case tgerr.Is(err, "CHANNEL_PRIVATE"), tgerr.Is(err, "USER_BANNED_IN_CHANNEL"), tgerr.Is(err, "CHAT_WRITE_FORBIDDEN"):
		return ErrDiscussionBanned
	}
	return humanError(err)
}
