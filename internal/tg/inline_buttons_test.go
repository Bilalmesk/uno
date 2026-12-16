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
				{Text: "With a query string", Type: &tg.InlineButtonTypeURL{URL: "https://t.me/reference?start=secret"}},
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
	// Three web buttons in the first row: a plain t.me link, one carrying a
	// query string, and one carrying a fragment. All three are https, so all
	// three open in the browser; the button kinds that do not open a page
	// (auth, webview, buy, requires-password) are still dropped, and the raw
	// callback data never reaches the page.
	if json.Unmarshal([]byte(raw), &rows) != nil || len(rows) != 2 || len(rows[0]) != 3 || len(rows[1]) != 1 {
		t.Fatalf("unexpected visible keyboard: %s", raw)
	}
	if strings.Contains(raw, "fixture-opaque") || rows[0][0].URL != "https://t.me/reference/12" ||
		rows[0][2].URL != "https://t.me/reference?start=secret" {
		t.Fatalf("raw data or a lost URL escaped: %s", raw)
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
	alert bool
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
	return &tg.MessagesBotCallbackAnswer{Message: "Selection changed", Alert: f.alert, URL: "https://example.invalid/ignored"}, nil
}

func TestPressInlineCallbackChecksCurrentRemoteMessage(t *testing.T) {
	m := testInlineMessage()
	session := inlineSession{key: [32]byte{1}, account: 77}
	press := InlineButtonPress{Peer: "channel:9", MsgID: 18, Row: 0, Col: 1,
		Proof: callbackProof(session, "channel:9", m, 0, 1, "<Next>", []byte("fixture-opaque"))}
	peer := &tg.InputPeerChannel{ChannelID: 9}
	api := &fixtureInlineAPI{found: []*tg.Message{m}}
	text, alert, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return true })
	if err != nil || text != "Selection changed" || alert || api.press == nil || api.press.MsgID != 18 ||
		api.press.Game || api.press.Password != nil || string(api.press.Data) != "fixture-opaque" {
		t.Fatalf("unexpected callback result: %q %v %+v", text, err, api.press)
	}
	api.press = nil
	if _, _, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return false }); !errors.Is(err, ErrStaleInlineButton) || api.press != nil {
		t.Fatal("a session/cache change still sent a callback")
	}
	api.found = nil
	if _, _, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return true }); !errors.Is(err, ErrStaleInlineButton) || api.press != nil {
		t.Fatal("missing source still sent a callback")
	}
}

func TestPressInlineCallbackCarriesTelegramsAlertFlag(t *testing.T) {
	m := testInlineMessage()
	session := inlineSession{key: [32]byte{2}, account: 77}
	press := InlineButtonPress{Peer: "channel:9", MsgID: 18, Row: 0, Col: 1,
		Proof: callbackProof(session, "channel:9", m, 0, 1, "<Next>", []byte("fixture-opaque"))}
	peer := &tg.InputPeerChannel{ChannelID: 9}
	api := &fixtureInlineAPI{found: []*tg.Message{m}, alert: true}
	text, alert, err := pressCurrentInlineButton(context.Background(), api, session, peer, press, func() bool { return true })
	if err != nil || text != "Selection changed" || !alert {
		t.Fatalf("the alert flag was lost: %q alert=%v err=%v", text, alert, err)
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

// A button opens in the system browser, the same handoff a link in the message
// text takes, so the only rule is the scheme. Anything the OS could be asked to
// run is refused here and again in the shell.
func TestInlineURLsPermitWebDestinationsAndNothingElse(t *testing.T) {
	for _, u := range []string{
		"https://t.me/telegram/3",
		"https://telegram.me/reference",
		"https://evil.invalid/reference",
		"https://example.com/login?token=abc#step",
		"http://example.com/plain",
	} {
		if got := inlineWebURL(u); got != u {
			t.Errorf("rejected a web destination %q", u)
		}
	}
	for _, u := range []string{
		"javascript:alert(1)", "file:///C:/Windows/system32/calc.exe", "data:text/html,<b>x</b>",
		"tg://resolve?domain=reference", "mailto:someone@example.com", "intent://scan/#Intent;end",
		"", "   ", "example.com/no-scheme", "/relative", "//example.com/protocol-relative",
	} {
		if got := inlineWebURL(u); got != "" {
			t.Errorf("accepted non-web destination %q", u)
		}
	}
}

// A keyboard must never disappear because the account has not finished
// settling: the URL buttons need no session at all, and only the callback
// buttons wait for one.
func TestURLButtonsSurviveWithoutASignedSession(t *testing.T) {
	raw := inlineMarkupJSONFor(inlineSession{}, false, "channel:9", testInlineMessage())
	var rows [][]inlineButton
	if json.Unmarshal([]byte(raw), &rows) != nil {
		t.Fatalf("unsigned markup was not JSON: %q", raw)
	}
	if len(rows) != 1 || len(rows[0]) != 2 || rows[0][0].URL != "https://t.me/reference/12" {
		t.Fatalf("the URL buttons did not survive an unsigned session: %s", raw)
	}
	if strings.Contains(raw, "proof") {
		t.Fatalf("an unsigned session produced a callback proof: %s", raw)
	}
}
