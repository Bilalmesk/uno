package tg

import (
	"path/filepath"
	"strings"
)

// subtitleExtensions are the file types a subtitle arrives in. The list is what
// the formats are called on disk rather than a guess about what a channel
// posts: a file named .srt beside an episode is a subtitle whatever else it is.
var subtitleExtensions = map[string]bool{
	".srt": true, ".vtt": true, ".ass": true, ".ssa": true, ".sub": true,
}

// subtitleLanguages are the language words a subtitle name carries. The name is
// split on anything that is not a letter or a digit, so ".ar.", " ara." and
// "-Arabic-" all read the same way; a token that is not in this table leaves the
// language empty rather than guessing.
var subtitleLanguages = map[string]string{
	"ar": "ar", "ara": "ar", "arb": "ar", "arabic": "ar",
	"en": "en", "eng": "en", "english": "en",
	"fr": "fr", "fre": "fr", "fra": "fr", "french": "fr",
	"es": "es", "spa": "es", "spanish": "es",
}

// subtitleFile says whether this file is a subtitle, and which language its
// name claims. An empty language is the honest answer for a name that does not
// say: a language shown beside a file is a fact, and a guess would be a wrong
// one on a real download.
func subtitleFile(name string) (language string, isSubtitle bool) {
	if name == "" || !subtitleExtensions[strings.ToLower(filepath.Ext(name))] {
		return "", false
	}
	lower := strings.ToLower(name)
	tokens := strings.FieldsFunc(lower, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
	})
	for _, token := range tokens {
		if code, known := subtitleLanguages[token]; known {
			return code, true
		}
	}
	return "", true
}

// subtitleEpisodeName is the name of the episode a subtitle belongs to, with the
// language word taken out. The word is a property of the file, not of the series:
// "The.Gift.S01E06.arabic" is the same series as "The.Gift.S01E06", and leaving
// it in would file the Arabic subtitle under a series of its own that no video
// is ever part of.
func subtitleEpisodeName(name string) string {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	lower := strings.ToLower(base)
	for i := 0; i < len(lower); {
		if !isNameChar(lower[i]) {
			i++
			continue
		}
		j := i
		for j < len(lower) && isNameChar(lower[j]) {
			j++
		}
		if _, known := subtitleLanguages[lower[i:j]]; !known {
			i = j
			continue
		}
		// Take the word out with one separator beside it, so the name keeps its
		// shape: "Show.S01E06.ar" becomes "Show.S01E06", not "Show.S01E06.".
		k := j
		for k < len(base) && !isNameChar(lower[k]) {
			k++
		}
		if k > j {
			return base[:i] + base[k:]
		}
		start := i
		for start > 0 && !isNameChar(lower[start-1]) {
			start--
		}
		return base[:start] + base[j:]
	}
	return base
}

// isNameChar is the same split the language lookup uses: a name is words
// separated by anything that is not a letter or a digit.
func isNameChar(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9'
}
