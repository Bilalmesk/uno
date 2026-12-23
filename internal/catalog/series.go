package catalog

import (
	"uno/internal/titles"
)

// SeriesKey turns a title into the key that decides whether two posts are the
// same series.
//
// Channels spell the same name many ways: with and without the Arabic
// diacritics, with أ or ا, with ة or ه, with tatweel inside a word, with dots
// between the words or spaces, in capitals or not. All of those have to land on
// one key, or a season is split across two entries and the missing-episode
// count becomes nonsense.
//
// The key is for grouping only. What a person sees is always the title as it
// was written, and what is stored as their decision is the match record.
func SeriesKey(title string) string {
	return titles.Key(title)
}

// SameSeries says whether two titles name the same thing, by key.
func SameSeries(a, b string) bool {
	ka, kb := SeriesKey(a), SeriesKey(b)
	return ka != "" && ka == kb
}
