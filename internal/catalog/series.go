package catalog

import (
	"strings"
	"unicode"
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
	var b strings.Builder
	b.Grow(len(title))
	for _, r := range title {
		switch {
		case unicode.Is(unicode.Mn, r): // harakat and other combining marks
			continue
		case r == '\u0640': // tatweel
			continue
		case r == 'أ' || r == 'إ' || r == 'آ' || r == 'ٱ':
			r = 'ا'
		case r == 'ة':
			r = 'ه'
		case r == 'ى':
			r = 'ي'
		case r == 'ؤ':
			r = 'و'
		case r == 'ئ':
			r = 'ي'
		}
		if unicode.IsPunct(r) || unicode.IsSymbol(r) {
			b.WriteRune(' ')
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	fields := strings.Fields(b.String())
	return strings.Join(fields, " ")
}

// SameSeries says whether two titles name the same thing, by key.
func SameSeries(a, b string) bool {
	ka, kb := SeriesKey(a), SeriesKey(b)
	return ka != "" && ka == kb
}
