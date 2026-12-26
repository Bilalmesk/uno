package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// A forum group is a group whose messages live in topics. Uno drew it as one
// flat history: no topic list, no bar above the history, no per-topic
// placeholder. This is the first slice - reading the topics - so the rest can
// be built on something that exists.

// topicPageLimit is how many topics are asked for at once and topicPageGuard
// how many pages are read before the list is called incomplete. A forum with
// more topics than this is reported as incomplete rather than paged forever.
const (
	topicPageLimit = 100
	topicPageGuard = 10
)

// ErrTopicsOffline is the answer when there is no signed-in session to ask.
var ErrTopicsOffline = errors.New("Connect to Telegram before opening the topics.")

// ErrTopicsNotForum is the answer for a chat that is not a forum: it has one
// history, not a list of topics, and the page draws it as it always did.
var ErrTopicsNotForum = errors.New("This chat is not a forum.")

// Topic is one topic row: what the topic list draws.
type Topic struct {
	ID    int    `json:"id"`
	Title string `json:"title"`
	// Closed is a topic that takes no new messages; Pinned is the one Telegram
	// keeps at the top of the list.
	Closed bool `json:"closed,omitempty"`
	Pinned bool `json:"pinned,omitempty"`
	// Unread is how many messages this account has not read in the topic.
	Unread int `json:"unread,omitempty"`
	// TopMessage is the newest message in the topic, which is what opening the
	// topic lands near.
	TopMessage int `json:"top,omitempty"`
}

// TopicList is a forum's topics, as far as this call could read them.
type TopicList struct {
	Topics []Topic `json:"topics"`
	// Total is how many topics Telegram said the forum has, when it said.
	Total int `json:"total"`
	// Complete is true only when every topic was read.
	Complete bool `json:"complete"`
}

// topicRPC is the one call the list needs. messages.getForumTopics is the
// method Telegram documents for a forum's topics, and it answers with the
// topic rows and the messages that start them.
type topicRPC interface {
	MessagesGetForumTopics(context.Context, *tg.MessagesGetForumTopicsRequest) (*tg.MessagesForumTopics, error)
}

// Topics answers a forum's topics, in the order Telegram sends them.
//
// The session is checked before each request and before each answer is used,
// and a chat that is not a forum is its own answer rather than an empty list:
// "no topics" and "not a forum" are different things to draw.
func (m *Manager) Topics(ctx context.Context, peerKey string) (TopicList, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return TopicList{}, ErrTopicsOffline
	}
	return m.topics(ctx, client.API(), current, peerKey)
}

func (m *Manager) topics(ctx context.Context, api topicRPC, current func() bool, key string) (TopicList, error) {
	if !current() {
		return TopicList{}, ErrTopicsOffline
	}
	peer, err := m.messagePeer(key)
	if err != nil {
		return TopicList{}, err
	}
	list := TopicList{}
	seen := make(map[int]bool)
	offsetDate, offsetID, offsetTopic := 0, 0, 0
	for page := 0; page < topicPageGuard; page++ {
		if !current() {
			return TopicList{}, ErrTopicsOffline
		}
		result, err := api.MessagesGetForumTopics(ctx, &tg.MessagesGetForumTopicsRequest{
			Peer:        peer,
			Q:           "",
			OffsetDate:  offsetDate,
			OffsetID:    offsetID,
			OffsetTopic: offsetTopic,
			Limit:       topicPageLimit,
		})
		if err != nil {
			return TopicList{}, topicError(err)
		}
		if !current() {
			return TopicList{}, ErrTopicsOffline
		}
		if result == nil {
			return list, nil
		}
		list.Total = result.Count
		topics, lastDate, lastID, lastTopic := topicRows(result.Topics, key, seen)
		list.Topics = append(list.Topics, topics...)
		// A short page is the end of the list, and a page that does not move the
		// cursor is the end of what can be read: either way, stop rather than ask
		// the same question again.
		if len(result.Topics) < topicPageLimit {
			list.Complete = list.Total == 0 || len(list.Topics) >= list.Total
			return list, nil
		}
		if lastID == 0 || (lastDate == offsetDate && lastID == offsetID && lastTopic == offsetTopic) {
			return list, nil
		}
		offsetDate, offsetID, offsetTopic = lastDate, lastID, lastTopic
	}
	return list, nil
}

// topicRows reads the topic rows out of one answer, and the cursor to continue
// from. A row is admitted only when it belongs to the chat that was asked, has
// a usable id, and has not been seen on an earlier page.
func topicRows(classes []tg.ForumTopicClass, key string, seen map[int]bool) (topics []Topic, lastDate, lastID, lastTopic int) {
	topics = make([]Topic, 0, len(classes))
	for _, class := range classes {
		row, ok := class.(*tg.ForumTopic)
		if !ok || row == nil || row.ID <= 0 || row.ID > 1<<31-1 {
			continue
		}
		// The cursor follows the last row of the page, which is the oldest in it:
		// continuing from the first would ask for the same page again.
		lastDate, lastID, lastTopic = row.Date, row.ID, row.ID
		if peerKey, ok := PeerKey(row.Peer); !ok || peerKey != key {
			continue
		}
		if seen[row.ID] {
			continue
		}
		seen[row.ID] = true
		topics = append(topics, Topic{
			ID:         row.ID,
			Title:      row.Title,
			Closed:     row.Closed,
			Pinned:     row.Pinned,
			Unread:     row.UnreadCount,
			TopMessage: row.TopMessage,
		})
	}
	return topics, lastDate, lastID, lastTopic
}

// topicError turns Telegram's refusals into the two answers the page has:
// a chat that is not a forum, and everything else as it came.
func topicError(err error) error {
	switch {
	case tgerr.Is(err, "CHANNEL_FORUM_MISSING"), tgerr.Is(err, "CHAT_FORUM_MISSING"):
		return ErrTopicsNotForum
	}
	return humanError(err)
}
