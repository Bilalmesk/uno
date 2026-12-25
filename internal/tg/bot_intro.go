package tg

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

const botAttemptLife = 10 * time.Minute

var (
	ErrBotIntroStale = errors.New("This bot preview has expired. Reload the conversation.")
	ErrBotStarting   = errors.New("Start is already in progress.")
	ErrBotOffline    = errors.New("Telegram is not connected.")
)

type BotIntro struct {
	Description string `json:"description,omitempty"`
	Attempt     string `json:"attempt"`
}

type BotStartResult struct {
	Message *store.Message `json:"message,omitempty"`
	Already bool           `json:"already_started,omitempty"`
}

type botIntroRPC interface {
	MessagesGetHistory(context.Context, *tg.MessagesGetHistoryRequest) (tg.MessagesMessagesClass, error)
	UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error)
	MessagesSendMessage(context.Context, *tg.MessagesSendMessageRequest) (tg.UpdatesClass, error)
}

type linkedBotRPC interface {
	MessagesStartBot(context.Context, *tg.MessagesStartBotRequest) (tg.UpdatesClass, error)
}

type botAttempt struct {
	token    string
	randomID int64
	api      any
	peer     string
	param    string
	expires  time.Time
	busy     bool
	sent     bool
}

type botAttempts struct {
	mu    sync.Mutex
	items map[string]*botAttempt
}

func (m *Manager) BotIntro(ctx context.Context, key string) (*BotIntro, error) {
	client := m.connectedClient()
	if client == nil || m.Status().State != StateReady {
		return nil, ErrBotOffline
	}
	return m.botIntro(ctx, client.API(), key)
}

func (m *Manager) StartPlainBot(ctx context.Context, key, token string) (BotStartResult, error) {
	client := m.connectedClient()
	if client == nil || m.Status().State != StateReady {
		return BotStartResult{}, ErrBotOffline
	}
	return m.startPlainBot(ctx, client.API(), key, token)
}

func (m *Manager) directBot(key string) (*tg.InputPeerUser, error) {
	p, err := m.st.GetPeer(key)
	if err != nil {
		return nil, err
	}
	if p.Kind != store.KindUser || p.Self || !p.Bot || p.ID <= 0 || key != "user:"+strconv.FormatInt(p.ID, 10) {
		return nil, nil
	}
	return &tg.InputPeerUser{UserID: p.ID, AccessHash: p.AccessHash}, nil
}

// fullEmptyHistory uses the raw response. Rendering code drops service
// messages and may return empty cache on errors; neither means an empty chat.
func fullEmptyHistory(result tg.MessagesMessagesClass) bool {
	switch r := result.(type) {
	case *tg.MessagesMessages:
		return r != nil && len(r.Messages) == 0
	case *tg.MessagesMessagesSlice:
		return r != nil && !r.Inexact && r.Count == 0 && len(r.Messages) == 0
	default:
		return false
	}
}

func (m *Manager) inspectPlainBot(ctx context.Context, api botIntroRPC, key string) (*tg.InputPeerUser, string, error) {
	bot, err := m.directBot(key)
	if err != nil || bot == nil {
		return nil, "", err
	}
	// Don't hide locally kept messages (or another just-settled local send).
	rows, err := m.st.Messages(key, 0, 1)
	if err != nil || len(rows) != 0 {
		return nil, "", err
	}
	history, err := api.MessagesGetHistory(ctx, &tg.MessagesGetHistoryRequest{Peer: bot, Limit: 1})
	if err != nil || !fullEmptyHistory(history) {
		return nil, "", err
	}
	full, err := api.UsersGetFullUser(ctx, &tg.InputUser{UserID: bot.UserID, AccessHash: bot.AccessHash})
	if err != nil || full == nil || full.FullUser.ID != bot.UserID || full.FullUser.Blocked {
		return nil, "", err
	}
	for _, entity := range full.Users {
		if u, ok := entity.(*tg.User); ok && u != nil && u.ID == bot.UserID && (u.Deleted || !u.Bot) {
			return nil, "", nil
		}
	}
	desc := ""
	if info, ok := full.FullUser.GetBotInfo(); ok {
		if info.UserID != 0 && info.UserID != bot.UserID {
			return nil, "", nil
		}
		desc = strings.TrimSpace(info.Description)
		if runes := []rune(desc); len(runes) > 2400 {
			desc = string(runes[:2400])
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	// A message may have arrived while the bot's profile was loading.
	rows, err = m.st.Messages(key, 0, 1)
	if err != nil || len(rows) != 0 {
		return nil, "", err
	}
	return bot, desc, nil
}

func (m *Manager) botIntro(ctx context.Context, api botIntroRPC, key string) (*BotIntro, error) {
	bot, desc, err := m.inspectPlainBot(ctx, api, key)
	if err != nil || bot == nil {
		return nil, err
	}
	now := time.Now()
	set := &m.botStarts
	set.mu.Lock()
	defer set.mu.Unlock()
	if set.items == nil {
		set.items = make(map[string]*botAttempt)
	}
	for key, entry := range set.items {
		if !entry.busy && (entry.api != api || !now.Before(entry.expires)) {
			delete(set.items, key)
		}
	}
	if entry := set.items[key]; entry != nil {
		if entry.sent || entry.api != api {
			return nil, nil
		}
		return &BotIntro{Description: desc, Attempt: entry.token}, nil
	}
	if len(set.items) >= 64 {
		return nil, ErrBotIntroStale
	}
	entry, err := newBotAttempt(now, api)
	if err != nil {
		return nil, err
	}
	set.items[key] = entry
	return &BotIntro{Description: desc, Attempt: entry.token}, nil
}

func (m *Manager) startPlainBot(ctx context.Context, api botIntroRPC, key, token string) (BotStartResult, error) {
	set := &m.botStarts
	set.mu.Lock()
	attempt := set.items[key]
	if attempt == nil || attempt.token != token || attempt.api != api || !time.Now().Before(attempt.expires) {
		set.mu.Unlock()
		return BotStartResult{}, ErrBotIntroStale
	}
	if attempt.sent {
		set.mu.Unlock()
		return BotStartResult{Already: true}, nil
	}
	if attempt.busy {
		set.mu.Unlock()
		return BotStartResult{}, ErrBotStarting
	}
	attempt.busy = true
	set.mu.Unlock()
	defer func() {
		set.mu.Lock()
		attempt.busy = false
		set.mu.Unlock()
	}()

	bot, _, err := m.inspectPlainBot(ctx, api, key)
	if err != nil {
		return BotStartResult{}, err
	}
	if bot == nil {
		return BotStartResult{Already: true}, nil
	}
	// Plain Start is a normal /start command. Telegram Desktop uses
	// messages.startBot only to supply a deep-link token.
	// Keep the attempt's retry-stable ID reserved while the RPC and its
	// update envelope can arrive. A different same-chat message is not proof
	// that this /start was accepted.
	if !m.reserveSendID(attempt.randomID) {
		return BotStartResult{}, ErrBotStarting
	}
	defer m.endStandInSend(attempt.randomID)
	result, err := api.MessagesSendMessage(ctx, &tg.MessagesSendMessageRequest{
		Peer: bot, Message: "/start", RandomID: attempt.randomID,
	})
	if err != nil {
		// The same preview can be retried explicitly with the same RandomID;
		// never generate another ID for a possibly delivered command.
		return BotStartResult{}, err
	}
	set.mu.Lock()
	attempt.sent = true
	set.mu.Unlock()
	if msg := m.messageForSendReply(result, attempt.randomID, key); msg != nil {
		if peer, ok := PeerKey(msg.PeerID); ok && peer == key && msg.Out {
			cached := m.cacheMessage(key, msg)
			m.touchStartedBot(key, cached)
			return BotStartResult{Message: &cached}, nil
		}
	}
	if sent, ok := result.(*tg.UpdateShortSentMessage); ok && sent.ID > 0 {
		cached := store.Message{PeerKey: key, MsgID: sent.ID, TS: int64(sent.Date), Text: "/start", Out: true}
		_ = m.st.UpsertMessage(cached)
		m.touchStartedBot(key, cached)
		return BotStartResult{Message: &cached}, nil
	}
	return BotStartResult{}, nil // accepted; wait for the real update
}

func newBotAttempt(now time.Time, api any) (*botAttempt, error) {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return nil, err
	}
	id := int64(binary.BigEndian.Uint64(bytes[:8]) & math.MaxInt64)
	if id == 0 {
		id = 1
	}
	return &botAttempt{token: hex.EncodeToString(bytes[:]), randomID: id, api: api, expires: now.Add(botAttemptLife)}, nil
}

// PrepareLinkedBot records a validated private bot payload in memory only.
// The renderer receives an opaque attempt and cannot substitute the payload.
func (m *Manager) PrepareLinkedBot(key, param string) (string, error) {
	client := m.connectedClient()
	if client == nil || m.Status().State != StateReady {
		return "", ErrBotOffline
	}
	return m.prepareLinkedBot(client.API(), key, param)
}

func (m *Manager) prepareLinkedBot(api linkedBotRPC, key, param string) (string, error) {
	if len(param) == 0 || len(param) > 64 || !linkToken.MatchString(param) {
		return "", ErrBotIntroStale
	}
	if bot, err := m.directBot(key); err != nil || bot == nil {
		return "", ErrBotIntroStale
	}
	now := time.Now()
	set := &m.botStarts
	set.mu.Lock()
	defer set.mu.Unlock()
	if set.items == nil {
		set.items = make(map[string]*botAttempt)
	}
	for entryKey, entry := range set.items {
		if !entry.busy && (entry.api != api || !now.Before(entry.expires)) {
			delete(set.items, entryKey)
			continue
		}
		if entry.api == api && entry.peer == key && entry.param == param && !entry.sent && now.Before(entry.expires) {
			return entry.token, nil
		}
	}
	if len(set.items) >= 64 {
		return "", ErrBotIntroStale
	}
	entry, err := newBotAttempt(now, api)
	if err != nil {
		return "", err
	}
	entry.peer, entry.param = key, param
	set.items["link:"+entry.token] = entry
	return entry.token, nil
}

func (m *Manager) StartLinkedBot(ctx context.Context, key, token string) (BotStartResult, error) {
	client := m.connectedClient()
	if client == nil || m.Status().State != StateReady {
		return BotStartResult{}, ErrBotOffline
	}
	return m.startLinkedBot(ctx, client.API(), key, token)
}

func (m *Manager) startLinkedBot(ctx context.Context, api linkedBotRPC, key, token string) (BotStartResult, error) {
	set := &m.botStarts
	set.mu.Lock()
	attempt := set.items["link:"+token]
	if attempt == nil || attempt.peer != key || attempt.api != api || !time.Now().Before(attempt.expires) {
		set.mu.Unlock()
		return BotStartResult{}, ErrBotIntroStale
	}
	if attempt.sent {
		set.mu.Unlock()
		return BotStartResult{Already: true}, nil
	}
	if attempt.busy {
		set.mu.Unlock()
		return BotStartResult{}, ErrBotStarting
	}
	attempt.busy = true
	defer func() {
		set.mu.Lock()
		attempt.busy = false
		set.mu.Unlock()
	}()
	set.mu.Unlock()
	bot, err := m.directBot(key)
	if err != nil || bot == nil {
		return BotStartResult{}, ErrBotIntroStale
	}
	if err := ctx.Err(); err != nil {
		return BotStartResult{}, err
	}
	// Keep the attempt's retry-stable ID reserved while the RPC and its
	// update envelope can arrive. A different same-chat message is not proof
	// that this /start was accepted.
	if !m.reserveSendID(attempt.randomID) {
		return BotStartResult{}, ErrBotStarting
	}
	defer m.endStandInSend(attempt.randomID)
	result, err := api.MessagesStartBot(ctx, &tg.MessagesStartBotRequest{
		Bot:  &tg.InputUser{UserID: bot.UserID, AccessHash: bot.AccessHash},
		Peer: bot, RandomID: attempt.randomID, StartParam: attempt.param,
	})
	if err != nil {
		return BotStartResult{}, err
	}
	set.mu.Lock()
	attempt.sent = true
	set.mu.Unlock()
	if msg := m.messageForSendReply(result, attempt.randomID, key); msg != nil {
		if peer, ok := PeerKey(msg.PeerID); ok && peer == key && msg.Out {
			cached := m.cacheMessage(key, msg)
			m.touchStartedBot(key, cached)
			return BotStartResult{Message: &cached}, nil
		}
	}
	return BotStartResult{}, nil
}

func (m *Manager) touchStartedBot(key string, msg store.Message) {
	if err := m.st.TouchDialog(key, msg.MsgID, msg.TS, 0); err == nil && m.hub != nil {
		m.hub.Publish(Event{Type: "dialogs"})
	}
}
