package tg

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// Translation stays on Telegram's own service and is explicitly requested for
// the exact ordinary text already visible in the current account and chat.
// The plain-text RPC form cannot accidentally translate an unseen newer edit
// or flatten a concealed entity from a newly replaced message.
const (
	maxTranslateMessages    = 10
	maxTranslateTextBytes   = 16 * 1024
	maxTranslateBatchBytes  = 64 * 1024
	maxTranslateEntityBytes = 8 * 1024
	maxTranslateEntities    = 64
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

// TranslateRevision identifies the displayed text, formatting ranges and
// caption kind. The core independently checks both the current account's
// cached row and Telegram's current exact message; no file IDs or refs travel
// from the page in this request.
type TranslateRevision struct {
	Text      string `json:"text"`
	EditTS    int64  `json:"edit_ts"`
	Entities  string `json:"entities"`
	MediaKind string `json:"media_kind"`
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
	cached := func(id int, source TranslateRevision) (translationMediaIdentity, bool) {
		row, err := st.GetMessage(peerKey, id)
		if err != nil || !cachedTranslateSource(row, peerKey, id, source) {
			return translationMediaIdentity{}, false
		}
		return cachedTranslationMedia(row)
	}
	return scopedTranslation(ctx, client.API(), peer, peerKey, self.ID, clean, lang, sources, current, cached)
}

func cachedTranslateSource(row store.Message, peer string, id int, source TranslateRevision) bool {
	return row.PeerKey == peer && row.MsgID == id && row.Text == source.Text && row.EditTS == source.EditTS &&
		normalizedTranslationEntities(row.Entities) == normalizedTranslationEntities(source.Entities) &&
		row.MediaKind == source.MediaKind && !row.Deleted && !row.Hidden &&
		!row.AutoDelete && row.TTL == 0 && row.Noforwards != store.ProtectionProtected
}

// These are visible, non-interactive styles only. Spoilers, folded quotes,
// unknown entities, custom emoji and hidden link targets are deliberately not
// converted into plaintext. Telegram measures spans in UTF-16 code units.
func normalizedTranslationEntities(raw string) string {
	if raw == "[]" {
		return ""
	}
	return raw
}

func visibleTranslationEntities(text, raw string) bool {
	if !utf8.ValidString(text) || len(raw) > maxTranslateEntityBytes {
		return false
	}
	raw = normalizedTranslationEntities(raw)
	if raw == "" {
		return true
	}
	var spans []TextEntity
	if err := json.Unmarshal([]byte(raw), &spans); err != nil || len(spans) == 0 || len(spans) > maxTranslateEntities {
		return false
	}
	// The canonical wire is emitted by entitiesToJSON. Re-encoding rejects
	// unknown/duplicate fields, null spans, malformed and noncanonical JSON.
	canonical, err := json.Marshal(spans)
	if err != nil || string(canonical) != raw {
		return false
	}
	units := utf16.Encode([]rune(text))
	boundary := func(i int) bool {
		return i == len(units) || (i >= 0 && i < len(units) && (units[i] < 0xdc00 || units[i] > 0xdfff))
	}
	for _, span := range spans {
		switch span.Type {
		case "bold", "italic", "underline", "strike", "code":
		default:
			return false
		}
		if span.Offset < 0 || span.Length <= 0 || span.Offset > len(units) ||
			span.Length > len(units)-span.Offset || !boundary(span.Offset) || !boundary(span.Offset+span.Length) {
			return false
		}
	}
	return true
}

func liveTranslationEntities(text string, entities []tg.MessageEntityClass, expected string) bool {
	if len(entities) > maxTranslateEntities {
		return false
	}
	// Do not let the projection silently drop an unknown union member.
	for _, e := range entities {
		switch v := e.(type) {
		case *tg.MessageEntityBold:
			if v == nil {
				return false
			}
		case *tg.MessageEntityItalic:
			if v == nil {
				return false
			}
		case *tg.MessageEntityUnderline:
			if v == nil {
				return false
			}
		case *tg.MessageEntityStrike:
			if v == nil {
				return false
			}
		case *tg.MessageEntityCode:
			if v == nil {
				return false
			}
		default:
			return false
		}
	}
	raw := entitiesToJSON(entities)
	return raw == normalizedTranslationEntities(expected) && visibleTranslationEntities(text, raw)
}

func allowedTranslationMedia(kind string) bool {
	switch kind {
	case "", "photo", "file", "video", "audio":
		return true
	default:
		return false
	}
}

// File identity stays in the core and is exact int64, not a rounded JS ID or
// an access hash. Only ordinary photo/document caption text is sent to the
// translation service, never the attachment, filename or file reference.
type translationMediaIdentity struct {
	kind            string
	photo, document int64
}

func translationIdentity(kind string, info MediaInfo) (translationMediaIdentity, bool) {
	if !allowedTranslationMedia(kind) || kind == "" || info.Kind != kind || info.Missing ||
		info.PhotoID < 0 || info.DocID < 0 || (info.PhotoID > 0) == (info.DocID > 0) {
		return translationMediaIdentity{}, false
	}
	if info.PhotoID > 0 && kind != "photo" {
		return translationMediaIdentity{}, false
	}
	return translationMediaIdentity{kind: kind, photo: info.PhotoID, document: info.DocID}, true
}

func cachedTranslationMedia(row store.Message) (translationMediaIdentity, bool) {
	if row.MediaKind == "" {
		return translationMediaIdentity{}, row.MediaJSON == "" || row.MediaJSON == "{}"
	}
	var info MediaInfo
	if len(row.MediaJSON) > 64*1024 || json.Unmarshal([]byte(row.MediaJSON), &info) != nil {
		return translationMediaIdentity{}, false
	}
	return translationIdentity(row.MediaKind, info)
}

func liveTranslationMedia(media tg.MessageMediaClass) (translationMediaIdentity, bool) {
	switch v := media.(type) {
	case nil:
		return translationMediaIdentity{}, true
	case *tg.MessageMediaEmpty:
		return translationMediaIdentity{}, v != nil
	case *tg.MessageMediaPhoto:
		if v == nil || v.Spoiler {
			return translationMediaIdentity{}, false
		}
	case *tg.MessageMediaDocument:
		if v == nil || v.Spoiler {
			return translationMediaIdentity{}, false
		}
	default:
		return translationMediaIdentity{}, false
	}
	kind, info := mediaFromTG(media)
	return translationIdentity(kind, info)
}

// ValidateTranslateRevisions bounds the exact provenance at both HTTP and core ingress.
func ValidateTranslateRevisions(ids []int, sources map[int]TranslateRevision) error {
	if len(ids) == 0 || len(ids) > maxTranslateMessages || len(sources) != len(ids) {
		return ErrTranslateSource
	}
	total := 0
	for _, id := range ids {
		source, ok := sources[id]
		if id <= 0 || id > 1<<31-1 || !ok || source.EditTS < 0 || strings.TrimSpace(source.Text) == "" ||
			len(source.Text) > maxTranslateTextBytes || !allowedTranslationMedia(source.MediaKind) ||
			!visibleTranslationEntities(source.Text, source.Entities) {
			return ErrTranslateSource
		}
		total += len(source.Text) + len(source.Entities)
	}
	if total > maxTranslateBatchBytes {
		return ErrTranslateSource
	}
	return nil
}

// verifyTranslateSources rejects empty, replaced, ambiguous, concealed or
// protected messages, including an attachment identity or formatting change. A positive chat protection check is also
// required; the cached protection flag alone is not permission.
func verifyTranslateSources(ctx context.Context, api videoSaveRPC, peer tg.InputPeerClass, peerKey string, selfID int64, ids []int, sources map[int]TranslateRevision, expected map[int]translationMediaIdentity) error {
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
			msg.Message != source.Text || int64(msg.EditDate) != source.EditTS ||
			!liveTranslationEntities(msg.Message, msg.Entities, source.Entities) ||
			messageLevelProtection(msg) != nil {
			return ErrTranslateSource
		}
		identity, valid := liveTranslationMedia(msg.Media)
		if !valid || identity != expected[msg.ID] || identity.kind != source.MediaKind {
			return ErrTranslateSource
		}
		seen[msg.ID] = true
	}
	if len(seen) != len(ids) || verifyVideoChat(ctx, api, peer, chats, selfID) != nil || ctx.Err() != nil {
		return ErrTranslateSource
	}
	return nil
}

func scopedTranslation(ctx context.Context, api scopedTranslateRPC, peer tg.InputPeerClass, peerKey string, selfID int64, ids []int, lang string, sources map[int]TranslateRevision, current func() bool, cached func(int, TranslateRevision) (translationMediaIdentity, bool)) ([]string, error) {
	if err := ValidateTranslateRevisions(ids, sources); err != nil {
		return nil, err
	}
	expected := make(map[int]translationMediaIdentity, len(ids))
	valid := func() bool {
		if !current() || ctx.Err() != nil {
			return false
		}
		for _, id := range ids {
			identity, ok := cached(id, sources[id])
			old, existed := expected[id]
			if !ok || identity.kind != sources[id].MediaKind || (existed && identity != old) {
				return false
			}
			expected[id] = identity
		}
		return current()
	}
	if !valid() || verifyTranslateSources(ctx, api, peer, peerKey, selfID, ids, sources, expected) != nil || !valid() {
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
	if verifyTranslateSources(ctx, api, peer, peerKey, selfID, ids, sources, expected) != nil || !valid() {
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
