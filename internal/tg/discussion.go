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

// discussion resolves the target and keeps the channel-to-discussion mapping
// for the session. The per-post call stays one call, because the copy's id is
// the landing and only Telegram knows it; what the cache saves is working out
// which chat in the reply is the discussion, which does not change for a
// channel between posts.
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
	// A channel whose discussion is already known does not need the reply's
	// chat list to name it again; a group's discussion is the group itself, and
	// the id is all the landing needs.
	known, cached := m.knownDiscussion(key)
	result, err := api.MessagesGetDiscussionMessage(ctx, &tg.MessagesGetDiscussionMessageRequest{
		Peer:  peer,
		MsgID: id,
	})
	if err != nil {
		return DiscussionTarget{}, discussionError(err)
	}
	// The reply carries the discussion's channel object, which the page needs
	// anyway to open it: absorbing it here is what gives the history an access
	// hash to read with.
	if m.st != nil && (len(result.Chats) > 0 || len(result.Users) > 0) {
		m.absorbEntities(result.Users, result.Chats)
	}
	for _, class := range result.Messages {
		msg, ok := class.(*tg.Message)
		if !ok || msg == nil {
			continue
		}
		// The copy's peer is the discussion, when Telegram says so. A reply
		// without one falls back to the channel's known discussion.
		if discKey, ok := PeerKey(msg.PeerID); ok && discKey != key {
			m.rememberDiscussion(key, discKey)
			return DiscussionTarget{PeerKey: discKey, MsgID: msg.ID}, nil
		}
		if cached {
			return DiscussionTarget{PeerKey: known, MsgID: msg.ID}, nil
		}
	}
	// The call worked and there is no copy of the post to land on: the post
	// exists in a channel whose comments are closed, or the discussion holds
	// nothing for it yet. Either way there is nothing to open.
	return DiscussionTarget{}, ErrCommentsClosed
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

// knownDiscussion reads the session's channel-to-discussion mapping.
func (m *Manager) knownDiscussion(channelKey string) (string, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	key, ok := m.discussionPeers[channelKey]
	return key, ok && key != ""
}

// rememberDiscussion keeps the mapping for the rest of the session. It is a
// hint, not a fact about the store: a channel that moves its discussion group
// is corrected by the next reply, which names the chat it actually returned.
func (m *Manager) rememberDiscussion(channelKey, discussionKey string) {
	if channelKey == "" || discussionKey == "" || channelKey == discussionKey {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.discussionPeers == nil {
		m.discussionPeers = make(map[string]string)
	}
	m.discussionPeers[channelKey] = discussionKey
}

// forgetDiscussions drops the mapping, for a sign-out or a profile close: the
// keys belong to one account's channels.
func (m *Manager) forgetDiscussions() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.discussionPeers = nil
}
