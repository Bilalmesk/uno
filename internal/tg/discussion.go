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
	// Which chat the reply is allowed to name: the ones it carried, when it
	// carried any. A message pointing anywhere else is not this post's copy.
	named := make(map[string]bool, len(result.Chats))
	for _, class := range result.Chats {
		if discKey, ok := chatPeerKey(class); ok {
			named[discKey] = true
		}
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
	discKey, ok := PeerKey(root.PeerID)
	// The landing has to be a chat the reply itself carried. That is the whole
	// admission check: the reply names the discussion, so a root in any other
	// chat - a user, a group that happened to be in the payload, the post's own
	// channel - is not this post's comments. A reply that carried no chats
	// names nothing and therefore opens nothing.
	if !ok || discKey == key || !named[discKey] {
		return DiscussionTarget{}, ErrCommentsClosed
	}
	return DiscussionTarget{PeerKey: discKey, MsgID: root.ID}, nil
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

// chatPeerKey names a chat object the way the store and the page do.
func chatPeerKey(c tg.ChatClass) (string, bool) {
	switch chat := c.(type) {
	case *tg.Channel:
		if chat == nil {
			return "", false
		}
		return PeerKey(&tg.PeerChannel{ChannelID: chat.ID})
	case *tg.Chat:
		if chat == nil {
			return "", false
		}
		return PeerKey(&tg.PeerChat{ChatID: chat.ID})
	}
	return "", false
}
