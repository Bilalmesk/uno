// Package titles turns the many spellings a channel uses for one name into the
// key the vault groups by, and clusters near-duplicate spellings onto one
// series.
//
// The rules are not invented here: they follow the parser the person already
// runs over his own channels, where a title is folded to a key and the same
// show spelled two ways lands in one cluster.
package titles

import (
	"strings"
	"unicode"
)

// Key folds a title to the form two posts have to share to be the same thing.
//
// Channels spell one name many ways: with and without the Arabic diacritics,
// with أ or ا, with ة or ه, with tatweel inside a word, with dots between the
// words or spaces, in capitals or not.
//
// The key is for grouping only. What a person sees is always the title as it was
// written.
func Key(title string) string {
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
	return strings.Join(strings.Fields(b.String()), " ")
}

// Same says whether two titles name the same thing, by key.
func Same(a, b string) bool {
	ka, kb := Key(a), Key(b)
	return ka != "" && ka == kb
}
