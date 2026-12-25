package tg

import (
	"context"
	"errors"
	"strings"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// Translation goes through Telegram's own service: messages.translateText over
// the account that is already signed in. That is the whole reason this file
// exists rather than a call to somebody's HTTP API - it costs nothing, needs no
// key, and the text never leaves the service that already holds it. The other
// providers AyuGram offers (Google, Yandex, Microsoft) each need an API key and
// bill per character, so they are not wired here.

const (
	// maxTranslateMessages is Telegram's own ceiling for one translate call.
	// Asking for more is refused before the request is made rather than by the
	// service, so the page can say why.
	maxTranslateMessages = 10
)

var (
	ErrTranslateOffline = errors.New("not connected to Telegram yet, try again in a moment")
	ErrTranslateEmpty   = errors.New("there is nothing to translate")
	ErrTranslateTarget  = errors.New("translation needs a two-letter language code")
	ErrTranslateCount   = errors.New("translate up to 10 messages at a time")
	ErrTranslatePartial = errors.New("Telegram did not translate every message. Try again.")
	// Telegram's translation is a service feature the account may not have.
	// Saying so is better than a generic failure: nothing the person does in
	// this window will change it.
	ErrTranslateUnavailable = errors.New("Telegram will not translate for this account right now.")
)

// translateRPC is the one call this file makes, named so a test can answer it
// without a session.
type translateRPC interface {
	MessagesTranslateText(context.Context, *tg.MessagesTranslateTextRequest) (*tg.MessagesTranslateResult, error)
}

// TranslateMessages translates the given messages of one chat into toLang and
// answers one string per message id, in the order asked.
func (m *Manager) TranslateMessages(ctx context.Context, peerKey string, ids []int, toLang string) ([]string, error) {
	lang, err := normalizeTranslateLang(toLang)
	if err != nil {
		return nil, err
	}
	clean, err := translateIDs(ids)
	if err != nil {
		return nil, err
	}
	client := m.connectedClient()
	if client == nil {
		return nil, ErrTranslateOffline
	}
	peer, err := m.messagePeer(peerKey)
	if err != nil {
		return nil, err
	}
	return translateMessages(ctx, client.API(), peer, clean, lang)
}

// normalizeTranslateLang accepts the two-letter codes the interface offers. It
// lowercases rather than rejecting, because "AR" and "ar" are the same request,
// and refuses anything else: a made-up code would come back as a service error
// that says nothing to the person reading it.
func normalizeTranslateLang(raw string) (string, error) {
	lang := strings.ToLower(strings.TrimSpace(raw))
	if len(lang) != 2 {
		return "", ErrTranslateTarget
	}
	for _, r := range lang {
		if r < 'a' || r > 'z' {
			return "", ErrTranslateTarget
		}
	}
	return lang, nil
}

// translateIDs keeps the request inside what one call may carry: positive
// 32-bit ids, no repeats, at most maxTranslateMessages.
func translateIDs(ids []int) ([]int, error) {
	if len(ids) == 0 {
		return nil, ErrTranslateEmpty
	}
	seen := make(map[int]bool, len(ids))
	clean := make([]int, 0, len(ids))
	for _, id := range ids {
		if id <= 0 || id > 1<<31-1 {
			return nil, ErrTranslateEmpty
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		clean = append(clean, id)
	}
	if len(clean) == 0 {
		return nil, ErrTranslateEmpty
	}
	if len(clean) > maxTranslateMessages {
		return nil, ErrTranslateCount
	}
	return clean, nil
}

// translateMessages is the call itself, and it validates on its own rather than
// trusting the caller: a zero id or eleven of them reaching Telegram comes back
// as a generic service failure, which is exactly the sentence the checks above
// exist to replace. The exported method checks first so an impossible request
// never reaches the store or the network; this checks again so no other caller
// can send one either.
func translateMessages(ctx context.Context, api translateRPC, peer tg.InputPeerClass, ids []int, toLang string) ([]string, error) {
	lang, err := normalizeTranslateLang(toLang)
	if err != nil {
		return nil, err
	}
	clean, err := translateIDs(ids)
	if err != nil {
		return nil, err
	}
	req := &tg.MessagesTranslateTextRequest{ToLang: lang}
	req.SetPeer(peer)
	req.SetID(clean)
	result, err := api.MessagesTranslateText(ctx, req)
	if err != nil {
		switch {
		case tgerr.Is(err, "PREMIUM_ACCOUNT_REQUIRED", "TRANSLATE_UNSUPPORTED", "LANG_CODE_INVALID", "LANG_CODE_NOT_SUPPORTED"):
			return nil, ErrTranslateUnavailable
		}
		return nil, humanError(err)
	}
	if result == nil || len(result.Result) != len(clean) {
		return nil, ErrTranslatePartial
	}
	out := make([]string, len(result.Result))
	for i, item := range result.Result {
		out[i] = item.Text
	}
	return out, nil
}
