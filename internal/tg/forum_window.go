package tg

import (
	"context"
	"database/sql"
	"errors"
	"sort"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A window around a message, and the window that lands on a first unread, are
// read back from the chat's cache on main. The cache keys a row by peer and
// carries no topic, so in a forum that read returns every topic of the forum at
// once - which is the one thing a topic switch must not show. Both windows in a
// topic are therefore built from the live answer, filtered to the topic, and
// only then cached for the chat's own history to see.

// topicWindowRadius is the peer-wide window's radius: 20 rows below the anchor
// and 20 above it, with the anchor itself included.
const topicWindowRadius = 20

// HistoryAroundInTopic opens an exact message inside a topic that is not in the
// local cache. The window comes from the live answer because the cached one
// cannot say which topic a row belongs to.
func (m *Manager) HistoryAroundInTopic(ctx context.Context, peerKey string, topic, id int) ([]store.Message, error) {
	if topic <= 0 {
		return nil, errors.New("no forum topic was named")
	}
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return nil, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	rows, _, err := m.topicWindow(ctx, client.API(), peerKey, topic, id, false, current)
	return rows, err
}

// HistoryUnreadInTopic is HistoryUnread for one topic: the same live window and
// the same rule that only an unread landing may advance over a gap in the ids.
func (m *Manager) HistoryUnreadInTopic(ctx context.Context, peerKey string, topic, first int) ([]store.Message, int, error) {
	if topic <= 0 {
		return nil, 0, errors.New("no forum topic was named")
	}
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return nil, 0, errors.New("Telegram is not connected yet. Try again in a moment.")
	}
	return m.topicWindow(ctx, client.API(), peerKey, topic, first, true, current)
}

func (m *Manager) topicWindow(ctx context.Context, rpc topicReadRPC, peerKey string, topic, id int,
	unread bool, current func() bool,
) ([]store.Message, int, error) {
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return nil, 0, err
	}
	refill := m.st.CollectRefillEpoch()
	res, err := m.historyReadCall(ctx, func(c context.Context) (tg.MessagesMessagesClass, error) {
		return readTopicResponse(c, rpc, &tg.MessagesGetRepliesRequest{
			Peer: ip, MsgID: topic, OffsetID: id, AddOffset: -topicWindowRadius, Limit: 2*topicWindowRadius + 1,
		}, current)
	}, current)
	if err != nil {
		return nil, 0, humanError(err)
	}
	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	msgs, users, chats := unpackMessages(res)
	// A service message is left out of a topic window on purpose: it carries no
	// reply header, so nothing in the answer shows it belongs to this topic, and
	// showing it would put another conversation's event in the page.
	// The window is projected from the store after the guarded writes, for the
	// same reason the page is: the wire row can be older than what this device
	// holds, and the window is what the reader lands on.
	var admittedIDs []int
	seen := make(map[int]bool, len(msgs))
	applied, err := m.st.ApplyRefillIfCurrentAdmitted(refill, func(write func(store.Message) (bool, error)) error {
		if !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		for _, msg := range msgs {
			if msg == nil || msg.ID <= 0 {
				continue
			}
			if actualPeer, ok := PeerKey(msg.PeerID); !ok || actualPeer != peerKey {
				continue
			}
			if !topicMember(msg, topic, peerKey) {
				continue
			}
			row := m.messageForCache(peerKey, msg)
			// Only a row the store admitted counts: a message removed since this
			// window started is skipped there, and letting it into the window
			// would let a refused row anchor the landing or stand as the gap
			// evidence the unread jump advances over.
			admitted, err := write(row)
			if err != nil {
				return err
			}
			if !admitted {
				continue
			}
			// A repeated row in one answer is still one row.
			if seen[msg.ID] {
				continue
			}
			seen[msg.ID] = true
			admittedIDs = append(admittedIDs, msg.ID)
		}
		return nil
	})
	if err != nil {
		return nil, 0, err
	}
	if !applied {
		return nil, 0, ErrHistoryRefillStale
	}
	// The page has always checked this; the window did not. A session that moved
	// while the window was being applied must not be handed a window of the
	// account it left, whatever the guarded writes admitted.
	if ctx.Err() != nil || !current() {
		return nil, 0, errStaleLinkRead
	}
	var rows []store.Message
	found := false
	for _, admittedID := range admittedIDs {
		row, err := m.st.GetMessage(peerKey, admittedID)
		// A row that is gone is not in the window. Any other failure is the store
		// failing, and an empty window would report that as "nothing here".
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, 0, err
		}
		rows = append(rows, row)
		found = found || admittedID == id
	}
	// The session can move while those rows are being read as well, and the
	// window is handed back after this point.
	if ctx.Err() != nil || !current() {
		return nil, 0, errStaleLinkRead
	}
	// The gap evidence is the store's own rows, not the ids the write admitted:
	// a row this device no longer holds cannot say the reader has read past a
	// gap, and it cannot be the message the landing advances to either.
	sparse := unread && !found
	if sparse {
		prior, next := false, 0
		for _, row := range rows {
			if row.MsgID > 0 && row.MsgID < id {
				prior = true
			}
			if row.MsgID > id && row.MsgID <= 1<<31-1 && (next == 0 || row.MsgID < next) {
				next = row.MsgID
			}
		}
		if prior && next > 0 {
			id, found = next, true
		}
	}
	if !found {
		return nil, 0, nil // do not open a stale cached result after a live miss
	}
	window := topicWindowRows(rows, id)
	for _, row := range window {
		if row.MsgID == id {
			return window, id, nil
		}
	}
	return nil, 0, nil
}

// topicWindowRows cuts the live answer down to the window a peer-wide read
// would have returned: the nearest rows on each side of the anchor, oldest
// first, so the two windows reach the window in the same shape.
func topicWindowRows(rows []store.Message, anchor int) []store.Message {
	sorted := make([]store.Message, len(rows))
	copy(sorted, rows)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].MsgID < sorted[j].MsgID })
	var earlier, later []store.Message
	for _, row := range sorted {
		if row.MsgID < anchor {
			earlier = append(earlier, row)
			if len(earlier) > topicWindowRadius {
				earlier = earlier[1:]
			}
			continue
		}
		if len(later) <= topicWindowRadius {
			later = append(later, row)
		}
	}
	out := make([]store.Message, 0, len(earlier)+len(later))
	out = append(out, earlier...)
	return append(out, later...)
}
