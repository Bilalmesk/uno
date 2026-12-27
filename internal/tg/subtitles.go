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
