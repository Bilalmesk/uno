package tg

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func testInlineMessage() *tg.Message {
	return &tg.Message{ID: 18, PeerID: &tg.PeerChannel{ChannelID: 9}, ReplyMarkup: &tg.ReplyInlineMarkup{
		Rows: []tg.KeyboardInlineButtonRow{
			{Buttons: []tg.KeyboardInlineButton{
				{Text: "Open", Type: &tg.InlineButtonTypeURL{URL: "https://t.me/reference/12"}},
				{Text: "<Next>", Type: &tg.InlineButtonTypeCallback{Data: []byte("fixture-opaque")}},
				{Text: "Auth", Type: &tg.InlineButtonTypeURLAuth{URL: "https://t.me/reference"}},
				{Text: "Magic", Type: &tg.InlineButtonTypeWebView{URL: "https://t.me/reference"}},
				{Text: "Checkout", Type: &tg.InlineButtonTypeBuy{}},
				{Text: "Requires password", Type: &tg.InlineButtonTypeCallback{RequiresPassword: true, Data: []byte("secret")}},
				{Text: "Invalid", Type: &tg.InlineButtonTypeURL{URL: "https://t.me/reference?start=secret"}},
				{Text: "Unset", Type: (*tg.InlineButtonTypeURL)(nil)},
			}},
			{Buttons: []tg.KeyboardInlineButton{
				{Text: "Back", Type: &tg.InlineButtonTypeCallback{Data: []byte("back")}},
			}},
		},
	}}
}

func TestInlineKeyboardSafeSubsetAndProofScope(t *testing.T) {
	m := testInlineMessage()
	session := inlineSession{key: [32]byte{1}, account: 77}
	raw := inlineMarkupJSON(session, "channel:9", m)
	var rows [][]inlineButton
	if json.Unmarshal([]byte(raw), &rows) != nil || len(rows) != 2 || len(rows[0]) != 2 || len(rows[1]) != 1 {
		t.Fatalf("unexpected visible keyboard: %s", raw)
	}
	if strings.Contains(raw, "fixture-opaque") || strings.Contains(raw, "secret") || rows[0][0].URL != "https://t.me/reference/12" {
		t.Fatalf("raw data or unsafe URL escaped: %s", raw)
	}
	next := rows[0][1]
	press := InlineButtonPress{Peer: "channel:9", MsgID: 18, Row: 0, Col: 1, Proof: next.Proof}
	if data, ok := matchCallback(session, press, m); !ok || string(data) != "fixture-opaque" {
		t.Fatal("the displayed callback did not resolve")
	}
	for _, wrong := range []InlineButtonPress{
		{Peer: "channel:90", MsgID: 18, Row: 0, Col: 1, Proof: next.Proof},
		{Peer: "channel:9", MsgID: 19, Row: 0, Col: 1, Proof: next.Proof},
		{Peer: "channel:9", MsgID: 18, Row: 1, Col: 0, Proof: next.Proof},
	} {
		if _, ok := matchCallback(session, wrong, m); ok {
			t.Fatal("accepted wrong chat, message or position")
		}
	}
	foreignProfile := inlineSession{key: session.key, account: 78}
	if _, ok := matchCallback(foreignProfile, press, m); ok {
		t.Fatal("accepted a foreign profile proof")
	}
	m.EditDate++
	if _, ok := matchCallback(session, press, m); ok {
		t.Fatal("accepted an old message revision")
	}
}

type fixtureInlineAPI struct {
	found []*tg.Message
	press *tg.MessagesGetBotCallbackAnswerRequest
}

func (f *fixtureInlineAPI) ChannelsGetMessages(_ context.Context, req *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error) {
	if p, ok := req.Channel.(*tg.InputChannel); !ok || p.ChannelID != 9 ||
		len(req.ID) != 1 || req.ID[0].(*tg.InputMessageID).ID != 18 {
		return nil, errors.New("wrong message lookup")
	}
	raw := make([]tg.MessageClass, len(f.found))
	for i, m := range f.found {
		raw[i] = m
	}
	return &tg.MessagesChannelMessages{Messages: raw}, nil
}

func (f *fixtureInlineAPI) MessagesGetMessages(context.Context, []tg.InputMessageClass) (tg.MessagesMessagesClass, error) {
	return nil, errors.New("unexpected non-channel lookup")
}

func (f *fixtureInlineAPI) MessagesGetBotCallbackAnswer(_ context.Context, req *tg.MessagesGetBotCallbackAnswerRequest) (*tg.MessagesBotCallbackAnswer, error) {
	f.press = req
	return &tg.MessagesBotCallbackAnswer{Message: "Selection changed", URL: "https://example.invalid/ignored"}, nil
}

func TestPressInlineCallbackChecksCurrentRemoteMessage(t *testing.T) {
	m := testInlineMessage()
	session := inlineSession{key: [32]byte{1}, account: 77}
	press := InlineButtonPress{Peer: "channel:9", MsgID: 18, Row: 0, Col: 1,
		Proof: callbackProof(session, "channel:9", m, 0, 1, "<Next>", []byte("fixture-opaque"))}
	peer := &tg.InputPeerChannel{ChannelID: 9}
	api := &fixtureInlineAPI{found: []*tg.Message{m}}
	text, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return true })
	if err != nil || text != "Selection changed" || api.press == nil || api.press.MsgID != 18 ||
		api.press.Game || api.press.Password != nil || string(api.press.Data) != "fixture-opaque" {
		t.Fatalf("unexpected callback result: %q %v %+v", text, err, api.press)
	}
	api.press = nil
	if _, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return false }); !errors.Is(err, ErrStaleInlineButton) || api.press != nil {
		t.Fatal("a session/cache change still sent a callback")
	}
	api.found = nil
	if _, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return true }); !errors.Is(err, ErrStaleInlineButton) || api.press != nil {
		t.Fatal("missing source still sent a callback")
	}
}

func TestCachedInlineButtonsNeverActivateDeletedMessages(t *testing.T) {
	s, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	msg := testInlineMessage()
	session := inlineSession{key: [32]byte{1}, account: 77}
	raw := inlineMarkupJSON(session, "channel:9", msg)
	press := InlineButtonPress{Peer: "channel:9", MsgID: 18, Row: 0, Col: 1,
		Proof: callbackProof(session, "channel:9", msg, 0, 1, "<Next>", []byte("fixture-opaque"))}
	if err := s.UpsertMessage(store.Message{PeerKey: press.Peer, MsgID: press.MsgID, InlineButtons: raw}); err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: s}
	if !m.cachedInlineCallback(press) {
		t.Fatal("button was lost on cache round-trip")
	}
	for _, get := range []func() ([]store.Message, error){
		func() ([]store.Message, error) { return s.Messages(press.Peer, 0, 50) },
		func() ([]store.Message, error) { return s.MessagesAround(press.Peer, press.MsgID, 20) },
	} {
		if rows, err := get(); err != nil || len(rows) != 1 || rows[0].InlineButtons != raw {
			t.Fatalf("history lost keyboard: %+v %v", rows, err)
		}
	}
	if _, err := s.MarkDeleted(press.Peer, press.MsgID, 300); err != nil {
		t.Fatal(err)
	}
	if m.cachedInlineCallback(press) {
		t.Fatal("recalled message remained actionable")
	}
}

func TestInlineURLsOnlyPermitReadOnlyTelegramDestinations(t *testing.T) {
	for _, u := range []string{
		"https://t.me/telegram/3",
		"https://telegram.me/reference",
		"https://telegram.dog/reference",
	} {
		if got := safeInlineURL(u); got != u {
			t.Errorf("rejected plain destination %q", got)
		}
	}
	for _, u := range []string{
		"https://t.me/+invite", "https://t.me/addstickers/reference", "https://t.me/web",
		"https://t.me/login/12", "https://t.me/invoice", "https://t.me/joinchat/reference",
		"https://t.me/reference?start=test", "https://t.me/reference?startapp=test",
		"https://t.me/reference?connect", "https://t.me/reference#details", "https://evil.invalid/reference",
		"https://t.me@evil.invalid/reference", "https://t.me:8443/reference", "javascript:alert(1)",
	} {
		if got := safeInlineURL(u); got != "" {
			t.Errorf("accepted non-navigation destination %q", got)
		}
	}
}
