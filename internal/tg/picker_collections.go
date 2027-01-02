package tg

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"

	"github.com/gotd/td/tg"
)

// Collection keys live outside the positive Telegram pack ID range. Only the
// named collections can be requested over HTTP.
const (
	stickerSearch    int64 = -4
	RecentStickers   int64 = -1
	FavoriteStickers int64 = -2
	SavedGIFs        int64 = -3
)

var errCollectionChanged = errors.New("collection changed, open it again")

func (m *Manager) pickerDocuments(ctx context.Context, key int64) ([]MediaInfo, error) {
	if key > 0 {
		return m.Stickers(ctx, key)
	}
	return m.PickerCollection(ctx, key)
}

func (m *Manager) PickerCollection(ctx context.Context, key int64) ([]MediaInfo, error) {
	return m.readCollection(ctx, key, "", "", "")
}

// Search text is used for this request only. Never replay it from a cache
// refresh after the user has closed the picker.
func (m *Manager) SearchStickers(ctx context.Context, query, emoji, lang string) ([]MediaInfo, error) {
	query, emoji = strings.TrimSpace(query), strings.TrimSpace(emoji)
	if (query == "" && emoji == "") || len(query)+len(emoji) > 512 || (lang != "en" && lang != "ar") {
		return nil, errors.New("invalid sticker search")
	}
	return m.readCollection(ctx, stickerSearch, query, emoji, lang)
}

func (m *Manager) readCollection(ctx context.Context, key int64, query, emoji, lang string) ([]MediaInfo, error) {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return nil, ErrUploadOffline
	}
	m.stickerMu.Lock()
	m.stickerDetailSeq++
	ticket := m.stickerDetailSeq
	gen := m.stickerGen[key]
	m.stickerMu.Unlock()
	var docs []tg.DocumentClass
	switch key {
	case stickerSearch:
		if query == "" && emoji == "" {
			return nil, errCollectionChanged
		}
		res, err := client.API().MessagesSearchStickers(ctx, &tg.MessagesSearchStickersRequest{Q: query, Emoticon: emoji, LangCode: []string{lang}, Limit: 50})
		if err != nil {
			return nil, humanError(err)
		}
		list, ok := res.(*tg.MessagesFoundStickers)
		if !ok || list == nil {
			return nil, errCollectionChanged
		}
		docs = list.Stickers
	case RecentStickers:
		res, err := client.API().MessagesGetRecentStickers(ctx, &tg.MessagesGetRecentStickersRequest{})
		if err != nil {
			return nil, humanError(err)
		}
		list, ok := res.(*tg.MessagesRecentStickers)
		if !ok || list == nil {
			return nil, errCollectionChanged
		}
		docs = list.Stickers
	case FavoriteStickers:
		res, err := client.API().MessagesGetFavedStickers(ctx, 0)
		if err != nil {
			return nil, humanError(err)
		}
		list, ok := res.(*tg.MessagesFavedStickers)
		if !ok || list == nil {
			return nil, errCollectionChanged
		}
		docs = list.Stickers
	case SavedGIFs:
		res, err := client.API().MessagesGetSavedGifs(ctx, 0)
		if err != nil {
			return nil, humanError(err)
		}
		list, ok := res.(*tg.MessagesSavedGifs)
		if !ok || list == nil {
			return nil, errCollectionChanged
		}
		docs = list.Gifs
	default:
		return nil, errors.New("unknown collection")
	}
	resolved := make(map[int64]MediaInfo)
	out := make([]MediaInfo, 0, len(docs))
	for _, raw := range docs {
		doc, ok := raw.(*tg.Document)
		if !ok || doc == nil || doc.ID <= 0 {
			continue
		}
		if _, exists := resolved[doc.ID]; exists {
			continue
		}
		var sticker, animated, excluded bool
		for _, a := range doc.Attributes {
			switch attr := a.(type) {
			case *tg.DocumentAttributeSticker:
				sticker = true
				excluded = excluded || attr.Mask
			case *tg.DocumentAttributeAnimated:
				animated = true
			case *tg.DocumentAttributeCustomEmoji:
				excluded = true
			}
		}
		eligible := sticker
		if key == SavedGIFs {
			eligible = !sticker && (animated || doc.MimeType == "image/gif")
		}
		if excluded || !eligible {
			continue
		}
		info := stickerInfo(doc)
		if key == SavedGIFs {
			info.Kind = "gif"
		}
		resolved[doc.ID] = info
		out = append(out, info)
		if len(out) == stickerCacheLimit {
			break
		}
	}
	if !current() {
		return nil, ErrUploadOffline
	}
	m.stickerMu.Lock()
	defer m.stickerMu.Unlock()
	if m.stickerGen[key] != gen || ticket < m.stickerDetailApplied[key] {
		return nil, errCollectionChanged
	}
	m.cacheStickerList(key, ticket, resolved, true)
	return out, nil
}

// ChangePickerCollection sends only references resolved by this account. A
// successful mutation invalidates older list requests, including held replies.
func (m *Manager) ChangePickerCollection(ctx context.Context, action string, id int64) error {
	client, current := m.linkReadSession(ctx)
	if !current() {
		return ErrUploadOffline
	}
	var input *tg.InputDocument
	if action != "clear-recent" {
		info, known := m.stickerByID(id)
		if !known || (action == "remove-gif") != (info.Kind == "gif") {
			return ErrStickerNotLoaded
		}
		ref, err := base64.StdEncoding.DecodeString(info.FileRef)
		if err != nil {
			return ErrStickerNotLoaded
		}
		input = &tg.InputDocument{ID: id, AccessHash: info.AccessHash, FileReference: ref}
	}
	var key int64
	var ok bool
	var err error
	switch action {
	case "clear-recent":
		if id != 0 {
			return ErrStickerNotLoaded
		}
		key = RecentStickers
		ok, err = client.API().MessagesClearRecentStickers(ctx, &tg.MessagesClearRecentStickersRequest{})
	case "favorite", "unfavorite":
		key = FavoriteStickers
		ok, err = client.API().MessagesFaveSticker(ctx, &tg.MessagesFaveStickerRequest{ID: input, Unfave: action == "unfavorite"})
	case "remove-gif":
		key = SavedGIFs
		ok, err = client.API().MessagesSaveGif(ctx, &tg.MessagesSaveGifRequest{ID: input, Unsave: true})
	default:
		return errors.New("unknown collection action")
	}
	if err != nil {
		return humanError(err)
	}
	if !ok || !current() {
		return errCollectionChanged
	}
	m.stickerMu.Lock()
	defer m.stickerMu.Unlock()
	if action == "clear-recent" {
		m.retireStickerPack(key)
	} else {
		m.bumpStickerGen(key)
		if action != "favorite" && m.stickerSet[id] == key {
			delete(m.stickerSet, id)
			delete(m.stickers, id)
		}
	}
	return nil
}
