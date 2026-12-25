package tg

import (
	"context"
	"errors"
	"strings"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Translation stays on Telegram's own service and is explicitly requested for
// the exact ordinary text already visible in the current account and chat.
// The plain-text RPC form cannot accidentally translate an unseen newer edit
// or flatten a concealed entity from a newly replaced message.
const (
	maxTranslateMessages   = 10
	maxTranslateTextBytes  = 16 * 1024
	maxTranslateBatchBytes = 64 * 1024
)

var (
	ErrTranslateOffline     = errors.New("not connected to Telegram yet, try again in a moment")
	ErrTranslateEmpty       = errors.New("there is nothing to translate")
	ErrTranslateTarget      = errors.New("translation needs a two-letter language code")
	ErrTranslateCount       = errors.New("translate up to 10 messages at a time")
	ErrTranslatePartial     = errors.New("Telegram did not translate every message. Try again.")
	ErrTranslateUnavailable = errors.New("Telegram will not translate for this account right now.")
	ErrTranslateSource      = errors.New("Could not confirm the original message for translation.")
)

// TranslateRevision is the exact plain text and edit timestamp shown by the
// caller. Neither is accepted as authorization: the core independently checks
// the account's cached row and Telegram's current exact message.
type TranslateRevision struct {
	Text   string `json:"text"`
	EditTS int64  `json:"edit_ts"`
}

type translateRPC interface {
	MessagesTranslateText(context.Context, *tg.MessagesTranslateTextRequest) (*tg.MessagesTranslateResult, error)
}

type scopedTranslateRPC interface {
	translateRPC
	videoSaveRPC
}

func (m *Manager) TranslateMessages(ctx context.Context, peerKey string, ids []int, toLang string, sources map[int]TranslateRevision) ([]string, error) {
	lang, err := normalizeTranslateLang(toLang)
	if err != nil {
		return nil, err
	}
	clean, err := translateIDs(ids)
	if err != nil {
		return nil, err
	}
	if err := ValidateTranslateRevisions(clean, sources); err != nil {
		return nil, err
	}
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady && m.self != nil && m.self.ID > 0
	st := m.st
	m.mu.Unlock()
	if client == nil || client.API() == nil || !ready || st == nil {
		return nil, ErrTranslateOffline
	}
	peer, err := m.messagePeer(peerKey)
	if err != nil || folderPeerKey(peer, self.ID) != peerKey {
		return nil, ErrTranslateSource
	}
	// The self constructor names Saved Messages; use the exact current
	// identity for the existing chat-protection helper.
	if _, ok := peer.(*tg.InputPeerSelf); ok {
		peer = &tg.InputPeerUser{UserID: self.ID}
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && m.client == client && m.self == self && m.st == st && m.state == StateReady
	}
	cached := func(id int, source TranslateRevision) bool {
		row, err := st.GetMessage(peerKey, id)
		return err == nil && cachedTranslateSource(row, peerKey, id, source)
	}
	return scopedTranslation(ctx, client.API(), peer, peerKey, self.ID, clean, lang, sources, current, cached)
}

func cachedTranslateSource(row store.Message, peer string, id int, source TranslateRevision) bool {
	return row.PeerKey == peer && row.MsgID == id && row.Text == source.Text && row.EditTS == source.EditTS &&
		(row.Entities == "" || row.Entities == "[]") && row.MediaKind == "" && !row.Deleted && !row.Hidden &&
		!row.AutoDelete && row.TTL == 0 && row.Noforwards != store.ProtectionProtected
}

// ValidateTranslateRevisions bounds the exact provenance at both HTTP and core ingress.
func ValidateTranslateRevisions(ids []int, sources map[int]TranslateRevision) error {
	if len(ids) == 0 || len(ids) > maxTranslateMessages || len(sources) != len(ids) {
		return ErrTranslateSource
	}
	total := 0
	for _, id := range ids {
		source, ok := sources[id]
		if id <= 0 || id > 1<<31-1 || !ok || source.EditTS < 0 || strings.TrimSpace(source.Text) == "" || len(source.Text) > maxTranslateTextBytes {
			return ErrTranslateSource
		}
		total += len(source.Text)
	}
	if total > maxTranslateBatchBytes {
		return ErrTranslateSource
	}
	return nil
}

// verifyTranslateSources rejects empty, replaced, ambiguous, formatted,
// concealed or protected messages. A positive chat protection check is also
// required; the cached protection flag alone is not permission.
func verifyTranslateSources(ctx context.Context, api videoSaveRPC, peer tg.InputPeerClass, peerKey string, selfID int64, ids []int, sources map[int]TranslateRevision) error {
	asked := make([]tg.InputMessageClass, 0, len(ids))
	for _, id := range ids {
		asked = append(asked, &tg.InputMessageID{ID: id})
	}
	var reply tg.MessagesMessagesClass
	var err error
	switch p := peer.(type) {
	case *tg.InputPeerChannel:
		reply, err = api.ChannelsGetMessages(ctx, &tg.ChannelsGetMessagesRequest{
			Channel: &tg.InputChannel{ChannelID: p.ChannelID, AccessHash: p.AccessHash}, ID: asked,
		})
	default:
		reply, err = api.MessagesGetMessages(ctx, asked)
	}
	if err != nil || ctx.Err() != nil || reply == nil {
		return ErrTranslateSource
	}
	messages, _, chats := unpackMessages(reply)
	seen := make(map[int]bool, len(ids))
	for _, msg := range messages {
		if msg == nil {
			return ErrTranslateSource
		}
		source, requested := sources[msg.ID]
		actual, known := PeerKey(msg.PeerID)
		if !requested || seen[msg.ID] || !known || actual != peerKey ||
			msg.Message != source.Text || int64(msg.EditDate) != source.EditTS || len(msg.Entities) != 0 ||
			messageLevelProtection(msg) != nil {
			return ErrTranslateSource
		}
		if msg.Media != nil {
			if _, empty := msg.Media.(*tg.MessageMediaEmpty); !empty {
				return ErrTranslateSource
			}
		}
		seen[msg.ID] = true
	}
	if len(seen) != len(ids) || verifyVideoChat(ctx, api, peer, chats, selfID) != nil || ctx.Err() != nil {
		return ErrTranslateSource
	}
	return nil
}

func scopedTranslation(ctx context.Context, api scopedTranslateRPC, peer tg.InputPeerClass, peerKey string, selfID int64, ids []int, lang string, sources map[int]TranslateRevision, current func() bool, cached func(int, TranslateRevision) bool) ([]string, error) {
	if err := ValidateTranslateRevisions(ids, sources); err != nil {
		return nil, err
	}
	valid := func() bool {
		if !current() || ctx.Err() != nil {
			return false
		}
		for _, id := range ids {
			if !cached(id, sources[id]) {
				return false
			}
		}
		return current()
	}
	if !valid() || verifyTranslateSources(ctx, api, peer, peerKey, selfID, ids, sources) != nil || !valid() {
		return nil, ErrTranslateSource
	}
	plain := make([]string, 0, len(ids))
	for _, id := range ids {
		plain = append(plain, sources[id].Text)
	}
	texts, err := translatePlainText(ctx, api, plain, lang)
	if !valid() {
		return nil, ErrTranslateSource
	}
	if err != nil {
		return nil, err
	}
	// A remote edit, deletion or protection change can arrive while the
	// translation service is working, even before the local cache learns it.
	// The final batched proof never exposes text from a different revision.
	if verifyTranslateSources(ctx, api, peer, peerKey, selfID, ids, sources) != nil || !valid() {
		return nil, ErrTranslateSource
	}
	return texts, nil
}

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

func translatePlainText(ctx context.Context, api translateRPC, plain []string, toLang string) ([]string, error) {
	lang, err := normalizeTranslateLang(toLang)
	if err != nil {
		return nil, err
	}
	if len(plain) == 0 || len(plain) > maxTranslateMessages {
		return nil, ErrTranslateCount
	}
	input := make([]tg.TextWithEntities, 0, len(plain))
	for _, text := range plain {
		if strings.TrimSpace(text) == "" || len(text) > maxTranslateTextBytes {
			return nil, ErrTranslateSource
		}
		input = append(input, tg.TextWithEntities{Text: text})
	}
	req := &tg.MessagesTranslateTextRequest{ToLang: lang}
	req.SetText(input)
	result, err := api.MessagesTranslateText(ctx, req)
	if err != nil {
		switch {
		case tgerr.Is(err, "PREMIUM_ACCOUNT_REQUIRED", "TRANSLATE_UNSUPPORTED", "LANG_CODE_INVALID", "LANG_CODE_NOT_SUPPORTED"):
			return nil, ErrTranslateUnavailable
		}
		return nil, humanError(err)
	}
	if result == nil || len(result.Result) != len(input) {
		return nil, ErrTranslatePartial
	}
	out := make([]string, len(result.Result))
	for i, item := range result.Result {
		// Until an entity-aware translation renderer is verified, do not
		// flatten any returned formatting (particularly spoiler entities).
		if len(item.Entities) != 0 || strings.TrimSpace(item.Text) == "" || len(item.Text) > maxTranslateTextBytes {
			return nil, ErrTranslateSource
		}
		out[i] = item.Text
	}
	return out, nil
}
