package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// MessagePage carries an exclusive server history cursor independently of
// the number and age of the rows Uno can display.
type MessagePage struct {
	Messages   []store.Message
	NextBefore int
}

// History refreshes a page for the background dialog catch-up.
func (m *Manager) History(ctx context.Context, peerKey string, before, limit int) ([]store.Message, error) {
	page, err := m.HistoryPage(ctx, peerKey, before, limit)
	return page.Messages, err
}

// HistoryPage loads one scoped page for a user-visible conversation.
func (m *Manager) HistoryPage(ctx context.Context, peerKey string, before, limit int) (MessagePage, error) {
	client, current := m.linkReadSession(ctx)
	if client == nil {
		return MessagePage{}, errors.New("not connected to Telegram yet, try again in a moment")
	}
	return m.readMessagePage(ctx, client.API(), peerKey, before, limit, current)
}

func (m *Manager) readMessagePage(ctx context.Context, rpc historyReadRPC, peerKey string, before, limit int,
	current func() bool,
) (MessagePage, error) {
	ip, err := m.messagePeer(peerKey)
	if err != nil {
		return MessagePage{}, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	refill := m.st.CollectRefillEpoch()
	res, err := readHistoryResponse(ctx, rpc, &tg.MessagesGetHistoryRequest{
		Peer: ip, OffsetID: before, Limit: limit,
	}, current)
	if err != nil {
		return MessagePage{}, err
	}

	modified, ok := res.AsModified()
	if !ok {
		return MessagePage{}, errChannelRead
	}
	msgs, users, chats := unpackMessages(res)
	raw := modified.GetMessages()
	var cursor int
	unavailable := make(map[int]bool)
	acceptable := func(id int) bool { return id > 0 && (before == 0 || id < before) }
	exactPeer := func(peer tg.PeerClass) bool {
		switch p := peer.(type) {
		case *tg.PeerUser:
			if p == nil {
				return false
			}
		case *tg.PeerChat:
			if p == nil {
				return false
			}
		case *tg.PeerChannel:
			if p == nil {
				return false
			}
		}
		key, ok := PeerKey(peer)
		return ok && key == peerKey
	}
	keepCursor := func(id int) {
		if acceptable(id) && (cursor == 0 || id < cursor) {
			cursor = id
		}
	}
	for _, item := range raw {
		switch v := item.(type) {
		case *tg.MessageEmpty:
			// A peerless placeholder can still advance this exact peer request.
			// It does not authorize looking up or painting a cached body.
			if v != nil && acceptable(v.ID) && (v.PeerID == nil || exactPeer(v.PeerID)) {
				unavailable[v.ID] = true
				keepCursor(v.ID)
			}
		case *tg.Message:
			if v != nil && exactPeer(v.PeerID) {
				keepCursor(v.ID)
			}
		case *tg.MessageService:
			if v != nil && exactPeer(v.PeerID) {
				keepCursor(v.ID)
			}
		}
	}
	if len(raw) != 0 && cursor == 0 {
		// A repeated or malformed page is not proof that history ended.
		return MessagePage{}, errors.New("Telegram did not return an older history page. Try again.")
	}

	var page MessagePage
	applied, err := m.st.ApplyRefillIfCurrent(refill, func(write func(store.Message) error) error {
		if ctx.Err() != nil || !current() {
			return errStaleLinkRead
		}
		m.absorbEntities(users, chats)
		for _, msg := range msgs {
			if msg == nil || !acceptable(msg.ID) || !exactPeer(msg.PeerID) || unavailable[msg.ID] {
				continue
			}
			if err := write(m.messageForCache(peerKey, msg)); err != nil {
				return err
			}
		}
		for _, msg := range unpackServices(res) {
			if !acceptable(msg.ID) || !exactPeer(msg.PeerID) || unavailable[msg.ID] {
				continue
			}
			// The guarded writer inserts service rows without overwriting an
			// ordinary message and without reinstating a concurrent removal.
			if err := write(serviceForCache(peerKey, msg)); err != nil {
				return err
			}
		}

		rows, err := m.st.Messages(peerKey, before, limit)
		if err != nil {
			return err
		}
		page.NextBefore = cursor
		if cursor > 0 && len(rows) == limit && rows[0].MsgID > cursor {
			// Additional cached rows may fill the display limit inside the
			// wire page. Continue from the displayed boundary in that case
			// rather than skipping fetched rows that did not fit.
			page.NextBefore = rows[0].MsgID
		}
		for _, row := range rows {
			if (cursor > 0 && row.MsgID < cursor) || unavailable[row.MsgID] {
				continue
			}
			page.Messages = append(page.Messages, row)
		}
		return nil
	})
	if err != nil {
		return MessagePage{}, err
	}
	if !applied {
		return MessagePage{}, ErrHistoryRefillStale
	}
	if ctx.Err() != nil || !current() {
		return MessagePage{}, errStaleLinkRead
	}
	return page, nil
}
