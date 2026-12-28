package tg

import (
	"context"
	"errors"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var errReplyKeyboardUnavailable = errors.New("Bot reply keyboard is unavailable.")

type replyKeyboardHistoryRPC interface {
	botCommandsRPC
	historyReadRPC
}

// One explicit, bounded lookup, not a cache read or a subscription. This
// projection is a snapshot only; a consumer must also retire it on chat
// navigation and message edits/deletions, and never use it as send authority.
func (m *Manager) readFreshReplyKeyboard(ctx context.Context, key string) (replyKeyboardProjection, error) {
	client, st, account, current := m.botCommandsReadSession(ctx)
	if client == nil || !current() {
		return unavailableReplyKeyboard()
	}
	return m.readReplyKeyboardHistory(ctx, st, client.API(), key, account, current)
}

func unavailableReplyKeyboard() (replyKeyboardProjection, error) {
	return replyKeyboardProjection{State: replyKeyboardUnknown}, errReplyKeyboardUnavailable
}

func (m *Manager) readReplyKeyboardHistory(ctx context.Context, st *store.Store, rpc replyKeyboardHistoryRPC, key string, account int64, current func() bool) (replyKeyboardProjection, error) {
	if st == nil || ctx.Err() != nil || !current() {
		return unavailableReplyKeyboard()
	}
	peer, err := st.GetPeer(key)
	if err != nil || !eligibleCommandBot(peer, key, account) {
		return unavailableReplyKeyboard()
	}
	read, err := st.BeginReplyKeyboardRead(key)
	if err != nil {
		return unavailableReplyKeyboard()
	}
	defer st.EndReplyRead(read)
	epoch := st.CollectRefillEpoch()
	// A peer replacement, timer deletion, or session retirement invalidates
	// this entire prospective snapshot. Never consult cached message bodies.
	stillCurrent := func() bool {
		if ctx.Err() != nil || !current() || st.CollectRefillEpoch() != epoch || !st.ReplyKeyboardReadCurrent(read) {
			return false
		}
		now, err := st.GetPeer(key)
		return err == nil && eligibleCommandBot(now, key, account) &&
			now.ID == peer.ID && now.AccessHash == peer.AccessHash && current() && ctx.Err() == nil &&
			st.CollectRefillEpoch() == epoch && st.ReplyKeyboardReadCurrent(read)
	}
	if !stillCurrent() {
		return unavailableReplyKeyboard()
	}
	full, err := rpc.UsersGetFullUser(ctx, &tg.InputUser{UserID: peer.ID, AccessHash: peer.AccessHash})
	if err != nil || !stillCurrent() || !verifiedReplyKeyboardBot(full, peer) {
		return unavailableReplyKeyboard()
	}
	req := &tg.MessagesGetHistoryRequest{
		Peer:  &tg.InputPeerUser{UserID: peer.ID, AccessHash: peer.AccessHash},
		Limit: replyKeyboardHistoryLimit,
	}
	// The existing history flood gate is the only route; no independently
	// retried history request, cache union, refill, or read receipt.
	res, err := m.historyRead(ctx, rpc, req, stillCurrent)
	if err != nil || !stillCurrent() {
		return unavailableReplyKeyboard()
	}
	snapshot, ok := replyKeyboardHistorySnapshot(req, res, account, peer)
	if !ok {
		return unavailableReplyKeyboard()
	}
	out := reduceReplyKeyboard(snapshot)
	if out.MessageID != 0 {
		visible, err := st.ReplyKeyboardReadVisible(read, out.MessageID, int64(out.Date), int64(out.EditDate))
		if err != nil || !visible {
			return unavailableReplyKeyboard()
		}
	}
	if !stillCurrent() {
		return unavailableReplyKeyboard()
	}
	// The reducer can distinguish a valid but bounded/unknown snapshot from
	// an explicit absence. No older page is consulted here.
	return out, nil
}

func verifiedReplyKeyboardBot(full *tg.UsersUserFull, peer store.Peer) bool {
	if full == nil || full.FullUser.ID != peer.ID || full.FullUser.Blocked || !replyKeyboardUserEvidence(full.Users, peer, true) {
		return false
	}
	// Bot commands need botInfo, but a reply keyboard is attached to a
	// message. Missing botInfo alone does not disprove the live bot.
	if info, ok := full.FullUser.GetBotInfo(); ok {
		if id, known := info.GetUserID(); known && id != peer.ID {
			return false
		}
	}
	return true
}

func replyKeyboardUserEvidence(users []tg.UserClass, peer store.Peer, required bool) bool {
	found := false
	for _, raw := range users {
		switch u := raw.(type) {
		case *tg.User:
			if u == nil || u.ID != peer.ID {
				continue
			}
			if found || u.Min || u.Deleted || u.Self || !u.Bot ||
				(u.AccessHash != 0 && u.AccessHash != peer.AccessHash) {
				return false
			}
			found = true
		case *tg.UserEmpty:
			if u != nil && u.ID == peer.ID {
				return false
			}
		}
	}
	return found || !required
}

// Telegram documents getHistory as date-descending; a zero-offset, zero-hash
// request asks for the newest rows. messages.messages is a full list;
// messages.messagesSlice may be incomplete. For a slice require an explicit
// first position (offset_id_offset=0), an exact count and a full bounded page
// or all counted rows. An empty slice, nonzero/absent position, inexact or
// short partial response establishes no prefix. Numeric message ID gaps alone
// do not prove missing messages. See core.telegram.org/method/messages.getHistory
// and core.telegram.org/constructor/messages.messagesSlice.
func replyKeyboardHistorySnapshot(req *tg.MessagesGetHistoryRequest, res tg.MessagesMessagesClass, account int64, peer store.Peer) (replyKeyboardSnapshot, bool) {
	var empty replyKeyboardSnapshot
	if req == nil || account <= 0 || peer.ID <= 0 || account == peer.ID || peer.AccessHash == 0 ||
		req.Limit != replyKeyboardHistoryLimit || req.OffsetID != 0 || req.OffsetDate != 0 ||
		req.AddOffset != 0 || req.MinID != 0 || req.MaxID != 0 || req.Hash != 0 {
		return empty, false
	}
	ip, ok := req.Peer.(*tg.InputPeerUser)
	if !ok || ip == nil || ip.UserID != peer.ID || ip.AccessHash != peer.AccessHash {
		return empty, false
	}
	var rows []tg.MessageClass
	var users []tg.UserClass
	exhausted := false
	switch v := res.(type) {
	case *tg.MessagesMessages:
		if v == nil || len(v.Topics) != 0 {
			return empty, false
		}
		rows, users, exhausted = v.Messages, v.Users, true
	case *tg.MessagesMessagesSlice:
		if v == nil || v.Inexact || len(v.Topics) != 0 {
			return empty, false
		}
		position, known := v.GetOffsetIDOffset()
		_, rate := v.GetNextRate()
		_, flood := v.GetSearchFlood()
		if !known || position != 0 || v.OffsetIDOffset != 0 || rate || flood || v.NextRate != 0 ||
			len(v.Messages) == 0 || v.Count < len(v.Messages) ||
			(v.Count > len(v.Messages) && len(v.Messages) != req.Limit) {
			return empty, false
		}
		rows, users, exhausted = v.Messages, v.Users, v.Count == len(v.Messages)
	default:
		return empty, false
	}
	if len(rows) > req.Limit || !replyKeyboardUserEvidence(users, peer, false) {
		return empty, false
	}
	lastID, lastDate := 0, 0
	for _, raw := range rows {
		m, ok := raw.(*tg.Message)
		if !ok || m == nil || !replyKeyboardPeer(m.PeerID, peer.ID) || m.ID <= 0 || m.Date <= 0 ||
			(lastID != 0 && m.ID >= lastID) || (lastDate != 0 && m.Date > lastDate) {
			return empty, false
		}
		lastID, lastDate = m.ID, m.Date
	}
	return replyKeyboardSnapshot{AccountID: account, BotID: peer.ID, VerifiedPrefix: true, Exhausted: exhausted, Rows: rows}, true
}
