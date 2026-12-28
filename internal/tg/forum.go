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
	// ReadInbox is the id this account has read this topic to, as Telegram
	// states it on the topic itself. It is the only read floor a topic has: the
	// chat's marker belongs to the whole forum, so a divider drawn from that
	// points at a message this topic never called unread.
	//
	// It is a pointer so that a stated floor is never lost to a zero value: a
	// full row always states one, and zero - a topic nobody has read - is a real
	// floor the page draws a line from. Null means Telegram gave a value that is
	// not a position in a chat (negative, or past the id bound), and the page
	// then draws nothing rather than guessing.
	ReadInbox *int `json:"read_inbox"`
}

// TopicList is a forum's topics, as far as this call could read them.
type TopicList struct {
	Topics []Topic `json:"topics"`
	// Total is how many topics Telegram said the forum has, when it said.
	Total int `json:"total"`
	// Complete indicates that one traversal reached the reported count
	// without an observed change in count, event count or ordering. It is not
	// an atomic snapshot guarantee. A short page alone is not the end.
	Complete bool `json:"complete"`
}

// topicRPC is the one call the list needs. messages.getForumTopics is the
// method Telegram documents for a forum's topics, and it answers with the
// topic rows and the messages they end on.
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

// topics walks the list from the cursor Telegram answered with, and stops when
// the count is reached, when the answer cannot carry a cursor forward, or when
// the cursor stops moving - never on a short page alone, because a short page is
// documented as compatible with more topics behind it.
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
	deleted := make(map[int]bool)
	var cursor topicCursor
	var pts int
	var creationOrder bool
	for page := 0; page < topicPageGuard; page++ {
		if !current() {
			return TopicList{}, ErrTopicsOffline
		}
		result, err := api.MessagesGetForumTopics(ctx, &tg.MessagesGetForumTopicsRequest{
			Peer:        peer,
			Q:           "",
			OffsetDate:  cursor.date,
			OffsetID:    cursor.id,
			OffsetTopic: cursor.topic,
			Limit:       topicPageLimit,
		})
		if err != nil {
			return TopicList{}, topicError(err)
		}
		if !current() {
			return TopicList{}, ErrTopicsOffline
		}
		if result == nil {
			// No answer at all: what was read is what the list has, and the
			// count decides whether that is everything.
			return list, nil
		}
		// A deletion witness applies even if the page cannot be combined
		// with the earlier traversal. Never retain or re-admit that ID.
		deletedEarlier := removeDeletedTopics(result, &list, deleted)
		if result.Count < 0 {
			return list, nil
		}
		if page == 0 {
			list.Total, pts, creationOrder = result.Count, result.Pts, result.OrderByCreateDate
		} else if result.Count != list.Total || result.Pts != pts || result.OrderByCreateDate != creationOrder || deletedEarlier {
			// A changed list may have inserted rows ahead of our cursor.
			// Keep only earlier partial rows (minus confirmed deletions),
			// never mix incompatible pages or retry without a new budget.
			list.Total = result.Count
			return list, nil
		}
		// The response ordering determines the next cursor's date.
		rows, next, moved := topicRows(result, key, seen, deleted)
		list.Topics = append(list.Topics, rows...)
		for _, class := range result.Topics {
			if row, ok := class.(*tg.ForumTopic); ok && row != nil && deleted[row.ID] {
				// Contradictory live/deleted rows are not completeness evidence.
				if rowKey, ok := PeerKey(row.Peer); ok && rowKey == key {
					return list, nil
				}
			}
		}
		if len(list.Topics) == list.Total && (list.Total > 0 || len(result.Topics) == 0) {
			list.Complete = true
			return list, nil
		}
		if len(list.Topics) > list.Total || len(result.Topics) == 0 {
			return list, nil
		}
		if len(rows) == 0 || !moved {
			// This page brought nothing new, or it cannot be continued from
			// honestly. Either way there is no next page to ask for, and the
			// list says so instead of claiming it read everything.
			return list, nil
		}
		if next == cursor {
			return list, nil
		}
		cursor = next
	}
	return list, nil
}

// removeDeletedTopics screens a page's explicit tombstones before any
// normal row is admitted. The ID is scoped to the requested forum response;
// remember it for this traversal so a later normal row cannot resurrect it.
func removeDeletedTopics(result *tg.MessagesForumTopics, list *TopicList, deleted map[int]bool) bool {
	for _, class := range result.Topics {
		row, ok := class.(*tg.ForumTopicDeleted)
		if ok && row != nil && row.ID > 0 && row.ID <= 1<<31-1 {
			deleted[row.ID] = true
		}
	}
	if len(deleted) == 0 {
		return false
	}
	kept := list.Topics[:0]
	for _, row := range list.Topics {
		if !deleted[row.ID] {
			kept = append(kept, row)
		}
	}
	removed := len(kept) != len(list.Topics)
	list.Topics = kept
	return removed
}

// topicCursor is where the next page starts: Telegram's three-part one. The
// date is the last topic's last message date, the id that message's id, and the
// topic the topic itself - not the topic row's own date, unless the list was
// asked for in creation order.
type topicCursor struct {
	date  int
	id    int
	topic int
}

// topicRows reads the topic rows out of one answer, and the cursor to continue
// from.
//
// A row is admitted only when it belongs to the chat that was asked, has a
// usable id, and has not been seen on an earlier page. The cursor comes from
// the last admitted row, and only when the answer proves its date: by activity
// order that date belongs to the topic's last message, and a message the answer
// did not carry for this same chat is not proof - so there is no cursor rather
// than an invented one.
// topicFloor is the read marker Telegram stated, or nil when it stated nothing
// usable. A negative value is not a position in a chat, so it is treated the
// same as a row that said nothing.
func topicFloor(read int) *int {
	if read < 0 || read > 1<<31-1 {
		return nil
	}
	floor := read
	return &floor
}

func topicRows(result *tg.MessagesForumTopics, key string, seen, deleted map[int]bool) (topics []Topic, next topicCursor, moved bool) {
	topics = make([]Topic, 0, len(result.Topics))
	byID := topicMessages(result.Messages)
	var last *tg.ForumTopic
	for _, class := range result.Topics {
		row, ok := class.(*tg.ForumTopic)
		if !ok || row == nil || row.ID <= 0 || row.ID > 1<<31-1 || deleted[row.ID] {
			continue
		}
		if peerKey, ok := PeerKey(row.Peer); !ok || peerKey != key {
			continue
		}
		// A reduced row states only its identity, title and icon: its peer, top
		// message, read floor and counts are not information Telegram gave, so a
		// row that is Short is not admitted at all rather than admitted with
		// zeroes that would read as a topic nobody has read, or worse, advance
		// the list's cursor and its completeness claim.
		if row.Short {
			continue
		}
		// The cursor follows the last row of the page, which is the oldest in
		// it: continuing from the first would ask for the same page again.
		last = row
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
			ReadInbox:  topicFloor(row.ReadInboxMaxID),
		})
	}
	if last == nil || last.TopMessage <= 0 {
		return topics, topicCursor{}, false
	}
	date := last.Date
	if !result.OrderByCreateDate {
		// The list is ordered by activity, so offset_date must be the date of
		// the topic's last message. Only the answer can say what that is, and
		// only for a message of this same chat.
		msg, ok := byID[last.TopMessage]
		if !ok {
			return topics, topicCursor{}, false
		}
		if peerKey, ok := PeerKey(msg.PeerID); !ok || peerKey != key {
			return topics, topicCursor{}, false
		}
		date = msg.Date
	}
	if date <= 0 {
		return topics, topicCursor{}, false
	}
	return topics, topicCursor{date: date, id: last.TopMessage, topic: last.ID}, true
}

// topicMessages indexes the messages an answer carried, so a topic's last
// message can be looked up without walking the page for each row.
func topicMessages(classes []tg.MessageClass) map[int]*tg.Message {
	byID := make(map[int]*tg.Message, len(classes))
	for _, class := range classes {
		msg, ok := class.(*tg.Message)
		if !ok || msg == nil || msg.ID <= 0 {
			continue
		}
		byID[msg.ID] = msg
	}
	return byID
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
