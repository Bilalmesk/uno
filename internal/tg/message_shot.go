package tg

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var ErrShotSource = errors.New("Could not confirm these messages for a shot.")

const maxShotMessages = 10

// ShotRevision identifies the exact rendered source. It contains no access
// hash, file reference or attachment bytes. A proof identifies this revision
// for the next verification; it is never a reusable permission token.
type ShotRevision struct {
	TranslateRevision
	PhotoRevision string `json:"photo_revision"`
	SenderKey     string `json:"sender_key"`
	TS            int64  `json:"ts"`
	Out           bool   `json:"out"`
	Reactions     string `json:"reactions"`
	ReplyTo       int    `json:"reply_to"`
}

func shotMediaKind(kind string) bool {
	switch kind {
	case "", "photo", "file", "video", "audio", "voice", "round", "gif", "sticker":
		return true
	}
	return false
}

// Only canonical visible styles and bounded spoiler ranges are admitted. The
// page permanently redacts those ranges before giving any text to the canvas.
func shotEntities(text, raw string) bool {
	if !utf8.ValidString(text) || len(raw) > maxTranslateEntityBytes {
		return false
	}
	raw = normalizedTranslationEntities(raw)
	if raw == "" {
		return true
	}
	var spans []entityInfo
	if json.Unmarshal([]byte(raw), &spans) != nil || len(spans) == 0 || len(spans) > maxTranslateEntities {
		return false
	}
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
		case "bold", "italic", "underline", "strike", "code", "spoiler":
		default:
			return false
		}
		if span.Off < 0 || span.Len <= 0 || span.Off > len(units) ||
			span.Len > len(units)-span.Off || !boundary(span.Off) || !boundary(span.Off+span.Len) ||
			span.URL != "" || span.Lang != "" || span.Doc != "" || span.Collapsed || span.Date != 0 {
			return false
		}
	}
	return true
}

func liveShotEntities(text string, entities []tg.MessageEntityClass, expected string) bool {
	if len(entities) > maxTranslateEntities {
		return false
	}
	for _, raw := range entities {
		switch e := raw.(type) {
		case *tg.MessageEntityBold:
			if e == nil {
				return false
			}
		case *tg.MessageEntityItalic:
			if e == nil {
				return false
			}
		case *tg.MessageEntityUnderline:
			if e == nil {
				return false
			}
		case *tg.MessageEntityStrike:
			if e == nil {
				return false
			}
		case *tg.MessageEntityCode:
			if e == nil {
				return false
			}
		case *tg.MessageEntitySpoiler:
			if e == nil {
				return false
			}
		default:
			return false
		}
	}
	raw := entitiesToJSON(entities)
	return raw == normalizedTranslationEntities(expected) && shotEntities(text, raw)
}

func ValidateShotRevisions(ids []int, sources map[int]ShotRevision) error {
	if len(ids) == 0 || len(ids) > maxShotMessages || len(sources) != len(ids) {
		return ErrShotSource
	}
	seen := make(map[int]bool, len(ids))
	total := 0
	for _, id := range ids {
		s, ok := sources[id]
		if id <= 0 || id > 1<<31-1 || seen[id] || !ok || s.EditTS < 0 || s.TS <= 0 || s.ReplyTo < 0 || s.ReplyTo > 1<<31-1 ||
			len(s.SenderKey) > 64 || len(s.Reactions) > 8192 || len(s.Text) > maxTranslateTextBytes ||
			!shotMediaKind(s.MediaKind) || (s.MediaKind == "" && strings.TrimSpace(s.Text) == "") ||
			!shotEntities(s.Text, s.Entities) || len(s.PhotoRevision) > 128 ||
			(s.MediaKind == "photo") != (s.PhotoRevision != "") {
			return ErrShotSource
		}
		seen[id] = true
		total += len(s.Text) + len(s.Entities) + len(s.Reactions)
	}
	if total > maxTranslateBatchBytes {
		return ErrShotSource
	}
	return nil
}

func shotIdentity(kind string, info MediaInfo) (translationMediaIdentity, bool) {
	if kind == "" || !shotMediaKind(kind) || info.Kind != kind || info.Missing ||
		info.PhotoID < 0 || info.DocID < 0 || (info.PhotoID > 0) == (info.DocID > 0) ||
		(info.PhotoID > 0 && kind != "photo") {
		return translationMediaIdentity{}, false
	}
	return translationMediaIdentity{kind: kind, photo: info.PhotoID, document: info.DocID}, true
}

func cachedShotSource(row store.Message, peer string, id int, s ShotRevision) (translationMediaIdentity, bool) {
	if !cachedTranslateSource(row, peer, id, s.TranslateRevision) || row.PhotoRevision != s.PhotoRevision ||
		row.SenderKey != s.SenderKey || row.TS != s.TS || row.Out != s.Out || row.Reactions != s.Reactions || row.ReplyTo != s.ReplyTo {
		return translationMediaIdentity{}, false
	}
	if row.MediaKind == "" {
		return translationMediaIdentity{}, row.MediaJSON == "" || row.MediaJSON == "{}"
	}
	var info MediaInfo
	if len(row.MediaJSON) > 64*1024 || json.Unmarshal([]byte(row.MediaJSON), &info) != nil {
		return translationMediaIdentity{}, false
	}
	return shotIdentity(row.MediaKind, info)
}

func liveShotIdentity(media tg.MessageMediaClass) (translationMediaIdentity, bool) {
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
	return shotIdentity(kind, info)
}

func shotPeerKey(peer tg.PeerClass) (string, bool) {
	// Typed nils in decoded union fields are unknown, not empty identifiers.
	switch p := peer.(type) {
	case *tg.PeerUser:
		if p == nil {
			return "", false
		}
	case *tg.PeerChannel:
		if p == nil {
			return "", false
		}
	case *tg.PeerChat:
		if p == nil {
			return "", false
		}
	}
	return PeerKey(peer)
}

func shotReactions(raw tg.MessageReactions, expected string) bool {
	for _, row := range raw.Results {
		switch v := row.Reaction.(type) {
		case *tg.ReactionEmoji:
			if v == nil {
				return false
			}
		case *tg.ReactionPaid:
			if v == nil {
				return false
			}
		case *tg.ReactionCustomEmoji:
			if v == nil {
				return false
			}
		default:
			return false
		}
	}
	return reactionsToJSON(raw) == expected
}

func verifyShotSources(ctx context.Context, api videoSaveRPC, peer tg.InputPeerClass, peerKey string, selfID int64, ids []int, sources map[int]ShotRevision, current func() bool, cached func(int, ShotRevision) (translationMediaIdentity, bool)) (string, error) {
	if ValidateShotRevisions(ids, sources) != nil || !current() || ctx.Err() != nil {
		return "", ErrShotSource
	}
	expected := make(map[int]translationMediaIdentity, len(ids))
	asked := make([]tg.InputMessageClass, 0, len(ids))
	for _, id := range ids {
		identity, ok := cached(id, sources[id])
		if !ok || identity.kind != sources[id].MediaKind {
			return "", ErrShotSource
		}
		expected[id] = identity
		asked = append(asked, &tg.InputMessageID{ID: id})
	}
	if !current() || ctx.Err() != nil {
		return "", ErrShotSource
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
	if err != nil || reply == nil || !current() || ctx.Err() != nil {
		return "", ErrShotSource
	}
	messages, _, chats := unpackMessages(reply)
	seen := make(map[int]bool, len(ids))
	for _, msg := range messages {
		if msg == nil {
			return "", ErrShotSource
		}
		s, requested := sources[msg.ID]
		actual, known := shotPeerKey(msg.PeerID)
		sender, senderKnown := shotPeerKey(msg.FromID)
		identity, valid := liveShotIdentity(msg.Media)
		replyTo := 0
		if header, ok := msg.ReplyTo.(*tg.MessageReplyHeader); ok && header != nil {
			replyTo = header.ReplyToMsgID
		}
		if !requested || seen[msg.ID] || !known || actual != peerKey || msg.Message != s.Text ||
			int64(msg.EditDate) != s.EditTS || int64(msg.Date) != s.TS || msg.Out != s.Out ||
			sender != s.SenderKey || (msg.FromID != nil && !senderKnown) || replyTo != s.ReplyTo ||
			!shotReactions(msg.Reactions, s.Reactions) ||
			!liveShotEntities(msg.Message, msg.Entities, s.Entities) ||
			messageLevelProtection(msg) != nil || !valid || identity != expected[msg.ID] ||
			(s.PhotoRevision != "" && messageRevision(msg) != s.PhotoRevision) {
			return "", ErrShotSource
		}
		seen[msg.ID] = true
	}
	if len(seen) != len(ids) || verifyVideoChat(ctx, api, peer, chats, selfID) != nil || !current() || ctx.Err() != nil {
		return "", ErrShotSource
	}
	// The proof is tied to the exact int64 attachment identities and source
	// revision, so a later same-caption document replacement cannot reuse it.
	h := sha256.New()
	fmt.Fprintf(h, "%d:%s:", selfID, peerKey)
	for _, id := range ids {
		identity, ok := cached(id, sources[id])
		if !ok || identity != expected[id] {
			return "", ErrShotSource
		}
		raw, err := json.Marshal(sources[id])
		if err != nil {
			return "", ErrShotSource
		}
		fmt.Fprintf(h, "%d:%d:%d:%d:", id, identity.photo, identity.document, len(raw))
		h.Write(raw)
	}
	if !current() || ctx.Err() != nil {
		return "", ErrShotSource
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (m *Manager) VerifyShotSources(ctx context.Context, peerKey string, ids []int, sources map[int]ShotRevision) (string, error) {
	if ValidateShotRevisions(ids, sources) != nil {
		return "", ErrShotSource
	}
	m.mu.Lock()
	client, self, ready := m.client, m.self, m.state == StateReady && m.self != nil && m.self.ID > 0
	st := m.st
	m.mu.Unlock()
	if client == nil || client.API() == nil || !ready || st == nil {
		return "", ErrShotSource
	}
	peer, err := m.messagePeer(peerKey)
	if err != nil || folderPeerKey(peer, self.ID) != peerKey {
		return "", ErrShotSource
	}
	if _, ok := peer.(*tg.InputPeerSelf); ok {
		peer = &tg.InputPeerUser{UserID: self.ID}
	}
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return ctx.Err() == nil && m.client == client && m.self == self && m.st == st && m.state == StateReady
	}
	cached := func(id int, source ShotRevision) (translationMediaIdentity, bool) {
		row, err := st.GetMessage(peerKey, id)
		if err != nil {
			return translationMediaIdentity{}, false
		}
		return cachedShotSource(row, peerKey, id, source)
	}
	return verifyShotSources(ctx, client.API(), peer, peerKey, self.ID, ids, sources, current, cached)
}
