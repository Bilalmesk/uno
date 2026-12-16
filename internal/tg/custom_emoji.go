package tg

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/gotd/td/tg"
)

// customEmojiMaxPerRequest mirrors tdesktop's kMaxPerRequest. Telegram answers
// a batch happily; one request per emoji is what turns a chat full of premium
// emoji into hundreds of calls.
const customEmojiMaxPerRequest = 100

// customEmojiCacheLimit bounds the resolved-document map. An entry is a few
// hundred bytes and a long session can see thousands of them; the map is a
// cache, not a record, so it is dropped when it grows past this rather than
// growing for the life of the process.
const customEmojiCacheLimit = 2048

// customEmojiInfo turns a custom emoji document into what the page needs. The
// access hash and the file reference stay in the core: the page asks by id and
// never holds either.
func customEmojiInfo(doc *tg.Document) MediaInfo {
	info := MediaInfo{
		Kind:       "custom_emoji",
		DocID:      doc.ID,
		AccessHash: doc.AccessHash,
		FileRef:    base64.StdEncoding.EncodeToString(doc.FileReference),
		DC:         doc.DCID,
		Size:       doc.Size,
		Mime:       doc.MimeType,
	}
	for _, a := range doc.Attributes {
		switch at := a.(type) {
		case *tg.DocumentAttributeImageSize:
			info.W, info.H = at.W, at.H
		case *tg.DocumentAttributeVideo:
			info.W, info.H = at.W, at.H
		case *tg.DocumentAttributeCustomEmoji:
			info.Alt = at.Alt
			info.Free = at.Free
			info.TextColor = at.TextColor
		}
	}
	return info
}

// CustomEmoji resolves document ids. Resolved documents are kept in the
// manager, so a second render asks for nothing and a message that scrolls back
// into view costs no request. One request is in flight at a time; a render that
// arrives while a batch is running waits for it and then finds the ids resolved
// rather than asking again.
func (m *Manager) CustomEmoji(ctx context.Context, ids []int64) (map[int64]MediaInfo, error) {
	out := make(map[int64]MediaInfo, len(ids))
	var missing []int64
	seen := make(map[int64]bool, len(ids))
	m.emojiMu.Lock()
	// The map is created here rather than in a constructor, because a nil map
	// write panics and reads from a nil map do not: every construction path,
	// including tests that build a Manager by hand, gets a working cache.
	if m.emoji == nil {
		m.emoji = make(map[int64]MediaInfo)
	}
	for _, id := range ids {
		if id <= 0 || seen[id] {
			continue
		}
		seen[id] = true
		if info, ok := m.emoji[id]; ok {
			out[id] = info
		} else {
			missing = append(missing, id)
		}
	}
	m.emojiMu.Unlock()
	if len(missing) == 0 {
		return out, nil
	}

	m.emojiFlight.Lock()
	defer m.emojiFlight.Unlock()
	// The batch that held the lock before this one may have resolved them.
	var still []int64
	m.emojiMu.Lock()
	for _, id := range missing {
		if info, ok := m.emoji[id]; ok {
			out[id] = info
		} else {
			still = append(still, id)
		}
	}
	m.emojiMu.Unlock()
	if len(still) == 0 {
		return out, nil
	}

	client := m.connectedClient()
	if client == nil {
		return out, errors.New("not connected to Telegram yet, try again in a moment")
	}
	for start := 0; start < len(still); start += customEmojiMaxPerRequest {
		end := start + customEmojiMaxPerRequest
		if end > len(still) {
			end = len(still)
		}
		docs, err := client.API().MessagesGetCustomEmojiDocuments(ctx, still[start:end])
		if err != nil {
			return out, humanError(err)
		}
		resolved := make(map[int64]MediaInfo, len(docs))
		for _, d := range docs {
			doc, ok := d.(*tg.Document)
			if !ok || doc == nil || doc.ID == 0 {
				continue
			}
			info := customEmojiInfo(doc)
			resolved[doc.ID] = info
			out[doc.ID] = info
		}
		m.emojiMu.Lock()
		if len(m.emoji)+len(resolved) > customEmojiCacheLimit {
			m.emoji = make(map[int64]MediaInfo, len(resolved))
		}
		for id, info := range resolved {
			m.emoji[id] = info
		}
		m.emojiMu.Unlock()
	}
	return out, nil
}

// downloadCustomEmoji fetches one resolved document to path.
func (m *Manager) downloadCustomEmoji(ctx context.Context, info MediaInfo, path string) error {
	loc, err := fileLocation(info, false)
	if err != nil {
		return err
	}
	build, err := m.mediaDownloader()
	if err != nil {
		return err
	}
	builder, err := build(loc)
	if err != nil {
		return err
	}
	if _, err := builder.ToPath(ctx, path); err != nil {
		return err
	}
	return nil
}

// CustomEmojiFile makes sure one custom emoji is on disk and returns its path
// and mime. The cache is keyed by document id, not by message: a custom emoji
// document has no message of its own.
func (m *Manager) CustomEmojiFile(ctx context.Context, id int64) (string, string, error) {
	if id <= 0 {
		return "", "", errors.New("no custom emoji id")
	}
	cacheID := fmt.Sprintf("custom:%d", id)
	resolved, err := m.CustomEmoji(ctx, []int64{id})
	if err != nil {
		return "", "", err
	}
	info, ok := resolved[id]
	if !ok {
		return "", "", errors.New("that custom emoji is not available")
	}
	if path, ok := m.st.MediaPath(cacheID); ok {
		if _, err := os.Stat(path); err == nil {
			return path, mimeFor(info, path, false), nil
		}
	}
	dir := filepath.Join(m.dir, "emoji")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	path := filepath.Join(dir, fmt.Sprintf("%d%s", id, extFor(info)))
	// A file reference expires. Without this, the cached document keeps the
	// dead reference and every later ask fails the same way until the process
	// restarts. One refresh, the same shape MediaFile uses for a stale preview.
	err = m.downloadCustomEmoji(ctx, info, path)
	if err != nil {
		m.emojiMu.Lock()
		delete(m.emoji, id)
		m.emojiMu.Unlock()
		fresh, ferr := m.CustomEmoji(ctx, []int64{id})
		if ferr != nil {
			return "", "", humanError(err)
		}
		next, ok := fresh[id]
		if !ok {
			return "", "", humanError(err)
		}
		if err := m.downloadCustomEmoji(ctx, next, path); err != nil {
			return "", "", humanError(err)
		}
		info = next
	}
	mime := mimeFor(info, path, false)
	var size int64
	if st, serr := os.Stat(path); serr == nil {
		size = st.Size()
	}
	_ = m.st.SetMediaPath(cacheID, path, mime, size)
	return path, mime, nil
}
