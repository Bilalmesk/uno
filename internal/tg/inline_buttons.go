package tg

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
)

// InlineButtonPress identifies a displayed button. Callback bytes are never
// sent to the renderer or accepted from it.
type InlineButtonPress struct {
	Peer  string `json:"peer"`
	MsgID int    `json:"msg_id"`
	Row   int    `json:"row"`
	Col   int    `json:"col"`
	Proof string `json:"proof"`
}

var ErrStaleInlineButton = errors.New("This bot button is no longer current. Refresh the chat and try again.")

type inlineButton struct {
	Text  string `json:"text"`
	URL   string `json:"url,omitempty"`
	Row   int    `json:"row,omitempty"`
	Col   int    `json:"col,omitempty"`
	Proof string `json:"proof,omitempty"`
}

type inlineSession struct {
	client  *telegram.Client
	run     context.Context
	key     [32]byte
	account int64
}

func newInlineButtonKey() (key [32]byte) {
	_, _ = rand.Read(key[:])
	return key
}

func (m *Manager) currentInlineSession() (inlineSession, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != StateReady || m.client == nil || m.self == nil || m.runContext == nil || !m.profileVerified.Load() {
		return inlineSession{}, false
	}
	return inlineSession{m.client, m.runContext, m.inlineButtonKey, m.self.ID}, true
}

const inlineLimit = 24

// inlineWebURL is the URL a bot button opens, in the system browser, through
// the same handoff an ordinary link in the message text already takes. The
// scheme is the only rule here: a bot can put the same URL in its message text,
// which Uno already opens externally, so holding the button to a narrower rule
// only breaks the app. javascript:, file:, data: and every other scheme are
// refused, and the shell checks the scheme again before the OS sees anything.
func inlineWebURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		return u.String()
	}
	return ""
}

// inlineButtonCount counts the buttons a stored keyboard carries, so a log line
// can say what arrived without printing the labels.
func inlineButtonCount(raw string) int {
	if raw == "" {
		return 0
	}
	var rows [][]inlineButton
	if json.Unmarshal([]byte(raw), &rows) != nil {
		return 0
	}
	n := 0
	for _, row := range rows {
		n += len(row)
	}
	return n
}

func callbackProof(session inlineSession, peer string, msg *tg.Message, row, col int, text string, data []byte) string {
	h := hmac.New(sha256.New, session.key[:])
	_, _ = fmt.Fprintf(h, "%d:%q:%d:%d:%d:%d:%q:", session.account, peer, msg.ID, msg.EditDate, row, col, text)
	_, _ = h.Write(data)
	return hex.EncodeToString(h.Sum(nil))
}

func inlineMarkupJSON(session inlineSession, peer string, msg *tg.Message) string {
	return inlineMarkupJSONFor(session, true, peer, msg)
}

// inlineMarkupJSONFor is the same render with the session's usability stated.
// A callback button needs a signed session, because the proof is what the core
// checks when the press comes back. A URL button needs nothing: it opens in the
// browser. Tying both to the session is what made a whole keyboard disappear
// while the account was still settling.
func inlineMarkupJSONFor(session inlineSession, signed bool, peer string, msg *tg.Message) string {
	if msg == nil {
		return ""
	}
	markup, ok := msg.ReplyMarkup.(*tg.ReplyInlineMarkup)
	if !ok || markup == nil {
		return ""
	}
	var rows [][]inlineButton
	for ri, row := range markup.Rows {
		if ri >= inlineLimit {
			break
		}
		var buttons []inlineButton
		for ci, b := range row.Buttons {
			if ci >= inlineLimit {
				break
			}
			text := strings.TrimSpace(b.Text)
			if text == "" || len(text) > 512 {
				continue
			}
			switch v := b.Type.(type) {
			case *tg.InlineButtonTypeURL:
				if v != nil {
					if href := inlineWebURL(v.URL); href != "" {
						buttons = append(buttons, inlineButton{Text: text, URL: href})
					}
				}
			case *tg.InlineButtonTypeCallback:
				if signed && v != nil && !v.RequiresPassword && len(v.Data) > 0 && len(v.Data) <= 64 {
					buttons = append(buttons, inlineButton{Text: text, Row: ri, Col: ci, Proof: callbackProof(session, peer, msg, ri, ci, text, v.Data)})
				}
			}
		}
		if len(buttons) > 0 {
			rows = append(rows, buttons)
		}
	}
	if len(rows) == 0 {
		return ""
	}
	buf, _ := json.Marshal(rows)
	return string(buf)
}

func (m *Manager) messageInlineMarkup(peer string, msg *tg.Message) string {
	session, signed := m.currentInlineSession()
	return inlineMarkupJSONFor(session, signed, peer, msg)
}

func matchCallback(session inlineSession, p InlineButtonPress, msg *tg.Message) ([]byte, bool) {
	if msg == nil || msg.ID != p.MsgID {
		return nil, false
	}
	peer, ok := PeerKey(msg.PeerID)
	if !ok || peer != p.Peer {
		return nil, false
	}
	markup, ok := msg.ReplyMarkup.(*tg.ReplyInlineMarkup)
	if !ok || markup == nil || p.Row < 0 || p.Row >= inlineLimit || p.Row >= len(markup.Rows) {
		return nil, false
	}
	buttons := markup.Rows[p.Row].Buttons
	if p.Col < 0 || p.Col >= inlineLimit || p.Col >= len(buttons) {
		return nil, false
	}
	b := buttons[p.Col]
	v, ok := b.Type.(*tg.InlineButtonTypeCallback)
	if !ok || v == nil || v.RequiresPassword || len(v.Data) == 0 || len(v.Data) > 64 {
		return nil, false
	}
	proof := callbackProof(session, peer, msg, p.Row, p.Col, strings.TrimSpace(b.Text), v.Data)
	return v.Data, hmac.Equal([]byte(p.Proof), []byte(proof))
}

func (m *Manager) cachedInlineCallback(p InlineButtonPress) bool {
	msg, err := m.st.GetMessage(p.Peer, p.MsgID)
	if err != nil || msg.Deleted || msg.TTL > 0 {
		return false
	}
	var rows [][]inlineButton
	if json.Unmarshal([]byte(msg.InlineButtons), &rows) != nil {
		return false
	}
	for _, row := range rows {
		for _, b := range row {
			if b.Proof != "" && b.Row == p.Row && b.Col == p.Col && hmac.Equal([]byte(p.Proof), []byte(b.Proof)) {
				return true
			}
		}
	}
	return false
}

// PressInlineButton performs one explicit, password-free callback using the
// current profile and the exact current Telegram message, not cached bytes.
// The answer is text only; Telegram's optional URL is never acted on here.
// PressInlineButton returns what the bot answered. The second value is
// Telegram's own alert flag: a bot that asked for a dialog gets one, and a bot
// that did not gets a passing notice. Guessing from the text would put a dialog
// over a window for a message Telegram meant as a line in the corner.
func (m *Manager) PressInlineButton(ctx context.Context, p InlineButtonPress) (string, bool, error) {
	before, ok := m.currentInlineSession()
	if !ok || !m.cachedInlineCallback(p) {
		return "", false, ErrStaleInlineButton
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(before.run, cancel)
	defer stop()

	peer, err := m.inputPeer(p.Peer)
	if err != nil {
		return "", false, ErrStaleInlineButton
	}
	return pressCurrentInlineButton(ctx, before.client.API(), before, peer, p, func() bool {
		after, ok := m.currentInlineSession()
		return ok && after == before && m.cachedInlineCallback(p)
	})
}

type inlineButtonAPI interface {
	ChannelsGetMessages(context.Context, *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error)
	MessagesGetMessages(context.Context, []tg.InputMessageClass) (tg.MessagesMessagesClass, error)
	MessagesGetBotCallbackAnswer(context.Context, *tg.MessagesGetBotCallbackAnswerRequest) (*tg.MessagesBotCallbackAnswer, error)
}

func pressCurrentInlineButton(ctx context.Context, api inlineButtonAPI, before inlineSession, peer tg.InputPeerClass, p InlineButtonPress, stillCurrent func() bool) (string, bool, error) {
	ids := []tg.InputMessageClass{&tg.InputMessageID{ID: p.MsgID}}
	var messages tg.MessagesMessagesClass
	var err error
	if ch, isChannel := peer.(*tg.InputPeerChannel); isChannel {
		messages, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: ch.ChannelID, AccessHash: ch.AccessHash},
			ID:      ids,
		})
	} else {
		messages, err = api.MessagesGetMessages(ctx, ids)
	}
	if err != nil {
		return "", false, humanError(err)
	}
	msgs, _, _ := unpackMessages(messages)
	for _, msg := range msgs {
		data, current := matchCallback(before, p, msg)
		if !current {
			continue
		}
		if ctx.Err() != nil || !stillCurrent() {
			return "", false, ErrStaleInlineButton
		}
		req := &tg.MessagesGetBotCallbackAnswerRequest{Peer: peer, MsgID: p.MsgID}
		req.SetData(data)
		answer, err := api.MessagesGetBotCallbackAnswer(ctx, req)
		if err != nil {
			return "", false, humanError(err)
		}
		if answer != nil {
			return answer.Message, answer.Alert, nil
		}
		return "", false, nil
	}
	return "", false, ErrStaleInlineButton
}
