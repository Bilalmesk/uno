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
	"regexp"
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

var inlineLinkPath = regexp.MustCompile(`^/[A-Za-z][A-Za-z0-9_]{0,31}(/[1-9][0-9]{0,9})?/?$`)

// Allow only plain, in-app Telegram destinations. In particular, Telegram
// invite/install/payment/actions and arbitrary web URLs are not bot navigation.
func safeInlineURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || !inlineLinkPath.MatchString(u.EscapedPath()) {
		return ""
	}
	switch strings.ToLower(u.Hostname()) {
	case "t.me", "telegram.me", "telegram.dog":
	default:
		return ""
	}
	link := ParseLinkEx(u.String())
	if link.Kind != LinkTelegram || link.Username == "" || link.Invite != "" || link.Chatlist != "" ||
		link.StickerSet != "" || !strings.EqualFold(strings.Split(strings.Trim(u.Path, "/"), "/")[0], link.Username) {
		return ""
	}
	// These are service routes, not peers. Older parsers may treat some as usernames.
	switch strings.ToLower(link.Username) {
	case "a", "addemoji", "addlist", "addstickers", "addstyle", "addtheme", "auction",
		"auth", "boost", "c", "call", "confirmphone", "contact", "giftcode", "invoice",
		"joinchat", "k", "login", "m", "nft", "proxy", "s", "setlanguage", "share",
		"socks", "web", "www", "z":
		return ""
	}
	return u.String()
}

func callbackProof(session inlineSession, peer string, msg *tg.Message, row, col int, text string, data []byte) string {
	h := hmac.New(sha256.New, session.key[:])
	_, _ = fmt.Fprintf(h, "%d:%q:%d:%d:%d:%d:%q:", session.account, peer, msg.ID, msg.EditDate, row, col, text)
	_, _ = h.Write(data)
	return hex.EncodeToString(h.Sum(nil))
}

func inlineMarkupJSON(session inlineSession, peer string, msg *tg.Message) string {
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
					if href := safeInlineURL(v.URL); href != "" {
						buttons = append(buttons, inlineButton{Text: text, URL: href})
					}
				}
			case *tg.InlineButtonTypeCallback:
				if v != nil && !v.RequiresPassword && len(v.Data) > 0 && len(v.Data) <= 64 {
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
	session, ok := m.currentInlineSession()
	if !ok {
		return ""
	}
	return inlineMarkupJSON(session, peer, msg)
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
func (m *Manager) PressInlineButton(ctx context.Context, p InlineButtonPress) (string, error) {
	before, ok := m.currentInlineSession()
	if !ok || !m.cachedInlineCallback(p) {
		return "", ErrStaleInlineButton
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(before.run, cancel)
	defer stop()

	peer, err := m.inputPeer(p.Peer)
	if err != nil {
		return "", ErrStaleInlineButton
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

func pressCurrentInlineButton(ctx context.Context, api inlineButtonAPI, before inlineSession, peer tg.InputPeerClass, p InlineButtonPress, stillCurrent func() bool) (string, error) {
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
		return "", humanError(err)
	}
	msgs, _, _ := unpackMessages(messages)
	for _, msg := range msgs {
		data, current := matchCallback(before, p, msg)
		if !current {
			continue
		}
		if ctx.Err() != nil || !stillCurrent() {
			return "", ErrStaleInlineButton
		}
		req := &tg.MessagesGetBotCallbackAnswerRequest{Peer: peer, MsgID: p.MsgID}
		req.SetData(data)
		answer, err := api.MessagesGetBotCallbackAnswer(ctx, req)
		if err != nil {
			return "", humanError(err)
		}
		if answer != nil {
			return answer.Message, nil
		}
		return "", nil
	}
	return "", ErrStaleInlineButton
}
