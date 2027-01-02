package tg

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"slices"
	"strconv"
	"strings"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// Scheduled IDs belong to a separate namespace. Never feed this response to
// the message cache, update handlers, read receipts or media download routes.
type ScheduledHistory struct {
	Peer    string          `json:"peer"`
	Items   []ScheduledItem `json:"items"`
	Partial bool            `json:"partial"`
}

type ScheduledItem struct {
	Date         int    `json:"date"`
	Preview      string `json:"preview"`
	Processing   bool   `json:"processing"`
	Repeats      bool   `json:"repeats"`
	RepeatPeriod int    `json:"repeat_period,omitempty"`
	Silent       bool   `json:"silent,omitempty"`
}

var ErrScheduledHistory = errors.New("Scheduled messages could not be loaded.")

type scheduledRPC interface {
	MessagesGetScheduledHistory(context.Context, *tg.MessagesGetScheduledHistoryRequest) (tg.MessagesMessagesClass, error)
}

type ScheduledText struct {
	Account      string `json:"account"`
	Peer         string `json:"peer"`
	Text         string `json:"text"`
	ScheduleDate int    `json:"schedule_date"`
	RepeatPeriod int    `json:"repeat_period,omitempty"`
	Silent       bool   `json:"silent"`
	// Nonce identifies the intent, not the attempt: a retry of the same
	// submission reuses it, so an ambiguous response cannot leave a second
	// scheduled message behind. Zero means the caller did not supply one.
	Nonce int64 `json:"nonce,omitempty"`
}

func (s ScheduledText) Valid() bool {
	// Telegram repeats in fixed seconds, not calendar months. Do not admit
	// the test data center's minute-long intervals in a real account.
	const day = 86400
	switch s.RepeatPeriod {
	case 0, day, 7 * day, 14 * day, 30 * day, 91 * day, 182 * day, 365 * day:
	default:
		return false
	}
	id, err := strconv.ParseInt(s.Account, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == s.Account &&
		validScheduleDate(s.ScheduleDate) && ValidMessageText(s.Text) == nil
}

type scheduledTextRPC interface {
	MessagesSendMessage(context.Context, *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error)
}

func (m *Manager) ScheduleText(ctx context.Context, draft ScheduledText) error {
	client, active := m.linkReadSession(ctx)
	if !active() || !draft.Valid() {
		return ErrMessageActionStale
	}
	self, _ := strconv.ParseInt(draft.Account, 10, 64)
	current := func() bool {
		m.mu.Lock()
		same := m.self != nil && m.self.ID == self && (draft.RepeatPeriod == 0 || m.self.Premium)
		m.mu.Unlock()
		return same && active()
	}
	if !current() {
		return ErrMessageActionStale
	}
	peer := m.scheduledPeer(ctx, draft.Peer, self)
	return submitScheduledText(ctx, client.API(), draft, peer, current)
}

// A queue entry is never a normal send. No optimistic history row, draft
// clear, retry or immediate-send fallback, even on an ambiguous response.
func submitScheduledText(ctx context.Context, api scheduledTextRPC, draft ScheduledText, peer tg.InputPeerClass, current func() bool) error {
	if peer == nil || !current() || ctx.Err() != nil || !draft.Valid() {
		return ErrMessageActionStale
	}
	nonce := draft.Nonce
	if nonce <= 0 {
		nonce = rand.Int63()
	}
	req := sendTextRequest(peer, draft.Text, 0, nonce, draft.Silent, nil, 0)
	req.SetScheduleDate(draft.ScheduleDate)
	if draft.RepeatPeriod != 0 {
		req.SetScheduleRepeatPeriod(draft.RepeatPeriod)
	}
	result, err := api.MessagesSendMessage(ctx, req)
	if err != nil || result == nil || !current() || ctx.Err() != nil {
		return ErrMessageActionUnconfirmed
	}
	updates, _, _ := actionUpdates(result)
	confirmed := confirmedOutgoingMessages(updates, draft.Peer, []int64{nonce}, draft.ScheduleDate)
	if len(confirmed) != 1 || confirmed[0].Message != draft.Text || confirmed[0].ScheduleRepeatPeriod != draft.RepeatPeriod {
		return ErrMessageActionUnconfirmed
	}
	return nil
}

func (m *Manager) scheduledPeer(ctx context.Context, key string, self int64) tg.InputPeerClass {
	if key == fmt.Sprintf("user:%d", self) {
		return &tg.InputPeerSelf{}
	}
	if m.st == nil || m.st.RequireDialog(ctx, key) != nil {
		return nil
	}
	p, err := m.st.GetPeer(key)
	if err != nil || p.Deleted || p.Self || p.ID <= 0 || key != fmt.Sprintf("%s:%d", p.Kind, p.ID) {
		return nil
	}
	switch {
	case p.Kind == store.KindChat:
		return &tg.InputPeerChat{ChatID: p.ID}
	case p.Kind == store.KindUser && p.AccessHash != 0:
		return &tg.InputPeerUser{UserID: p.ID, AccessHash: p.AccessHash}
	case p.Kind == store.KindChannel && p.AccessHash != 0:
		return &tg.InputPeerChannel{ChannelID: p.ID, AccessHash: p.AccessHash}
	}
	return nil
}

func (m *Manager) ScheduledMessages(ctx context.Context, key string) (ScheduledHistory, error) {
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady
	var selfID int64
	if self != nil {
		selfID = self.ID
	}
	m.mu.Unlock()
	if !ready || client == nil || selfID <= 0 || ctx.Err() != nil {
		return ScheduledHistory{}, ErrScheduledHistory
	}
	peer := m.scheduledPeer(ctx, key, selfID)
	if peer == nil {
		return ScheduledHistory{}, ErrScheduledHistory
	}
	current := func() bool {
		m.mu.Lock()
		same := m.client == client && m.self == self && self.ID == selfID && m.state == StateReady
		m.mu.Unlock()
		return same && m.scheduledPeer(ctx, key, selfID) != nil
	}
	return fetchScheduled(ctx, client.API(), key, peer, current)
}

// messages.getScheduledHistory takes no offset or limit. Hash zero requests
// a fresh snapshot. Flag incomplete sets instead of inventing a next page.
func fetchScheduled(ctx context.Context, api scheduledRPC, key string, peer tg.InputPeerClass, current func() bool) (ScheduledHistory, error) {
	if ctx.Err() != nil || peer == nil || !current() {
		return ScheduledHistory{}, ErrScheduledHistory
	}
	res, err := api.MessagesGetScheduledHistory(ctx, &tg.MessagesGetScheduledHistoryRequest{Peer: peer})
	if err != nil || ctx.Err() != nil || !current() {
		return ScheduledHistory{}, ErrScheduledHistory
	}
	var rows []tg.MessageClass
	partial := false
	switch v := res.(type) {
	case *tg.MessagesMessages:
		if v == nil {
			return ScheduledHistory{}, ErrScheduledHistory
		}
		rows = v.Messages
	case *tg.MessagesMessagesSlice:
		if v == nil {
			return ScheduledHistory{}, ErrScheduledHistory
		}
		rows = v.Messages
		partial = v.Inexact || v.Count != len(rows)
	case *tg.MessagesChannelMessages:
		if v == nil {
			return ScheduledHistory{}, ErrScheduledHistory
		}
		rows = v.Messages
		partial = v.Inexact || v.Count != len(rows)
	default:
		return ScheduledHistory{}, ErrScheduledHistory
	}
	out := ScheduledHistory{Peer: key, Items: []ScheduledItem{}, Partial: partial}
	for _, row := range rows {
		msg, ok := row.(*tg.Message)
		if !ok || msg == nil || msg.Date <= 0 {
			out.Partial = true
			continue
		}
		if k, ok := PeerKey(msg.PeerID); !ok || k != key {
			return ScheduledHistory{}, ErrScheduledHistory
		}
		out.Items = append(out.Items, ScheduledItem{
			Date: msg.Date, Preview: scheduledPreview(msg),
			Processing: msg.VideoProcessingPending, Repeats: msg.ScheduleRepeatPeriod > 0,
			RepeatPeriod: msg.ScheduleRepeatPeriod, Silent: msg.Silent,
		})
	}
	slices.SortStableFunc(out.Items, func(a, b ScheduledItem) int { return a.Date - b.Date })
	if len(out.Items) > 200 {
		out.Items = out.Items[:200]
		out.Partial = true
	}
	return out, nil
}

func scheduledPreview(m *tg.Message) string {
	if m.Noforwards || m.TTLPeriod != 0 || m.VideoProcessingPending {
		return ""
	}
	switch m.Media.(type) {
	case nil, *tg.MessageMediaEmpty:
	case *tg.MessageMediaWebPage:
		// A link preview is carried as the message's own media, so a scheduled
		// text message with a URL in it is not an attachment. Hiding its text
		// hid the message; only the attachment is hidden.
	default:
		return ""
	}
	for _, e := range m.Entities {
		if _, ok := e.(*tg.MessageEntitySpoiler); ok {
			return ""
		}
	}
	preview := []rune(strings.TrimSpace(m.Message))
	if len(preview) > 180 {
		return string(preview[:179]) + "…"
	}
	return string(preview)
}
