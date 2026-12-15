package catalog

import (
	"strings"

	"uno/internal/store"
)

// LabelChars is how much of the original caption is kept beside a row. The
// whole caption of a channel post can be a paragraph of credits; a short label
// is enough to show a person what the row came from.
const LabelChars = 120

// VaultItem turns a parse into the row the vault stores, and says whether it is
// worth storing at all.
//
// A parse that found no title is not a row: an emoji, a "new upload" and a
// credits-only post would otherwise fill the vault with entries nobody can use,
// and the person would have to clean them out by hand.
func (it Item) VaultItem(peerKey string, msgID int, size int64, label string) (store.VaultItem, bool) {
	key := SeriesKey(it.Title)
	if it.Kind == KindUnknown || key == "" {
		return store.VaultItem{}, false
	}
	return store.VaultItem{
		PeerKey:    peerKey,
		MsgID:      msgID,
		SeriesKey:  key,
		Title:      it.Title,
		Year:       it.Year,
		Season:     it.Season,
		Episode:    it.Episode,
		EpisodeEnd: it.EpisodeEnd,
		Quality:    it.Quality,
		Source:     it.Source,
		HDR:        it.HDR,
		Size:       size,
		Label:      Shorten(label, LabelChars),
		Confidence: it.Confidence,
	}, true
}

// Shorten cuts text to at most n runes without splitting a character in half.
func Shorten(text string, n int) string {
	text = strings.TrimSpace(text)
	if n <= 0 {
		return ""
	}
	count := 0
	for i := range text {
		if count == n {
			return strings.TrimSpace(text[:i])
		}
		count++
	}
	return text
}
