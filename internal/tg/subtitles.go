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
//
// Only the metadata after the episode marker is read. A title is a title: "Ar"
// is a name as readily as it is Arabic, and a film called "Ar Name" would carry
// a language it does not have if the whole name were searched. Two different
// tags in that metadata ("ar.en") contradict each other and say nothing.
func subtitleFile(name string) (language string, isSubtitle bool) {
	if name == "" || !subtitleExtensions[strings.ToLower(filepath.Ext(name))] {
		return "", false
	}
	tokens := subtitleTokens(strings.TrimSuffix(name, filepath.Ext(name)))
	language, _ = subtitleLanguageToken(tokens)
	return language, true
}

// subtitleTokens splits a name into the words a language could be written in:
// anything that is not a letter or a digit separates them.
type subtitleToken struct {
	text       string
	start, end int
}

func subtitleTokens(base string) []subtitleToken {
	out := []subtitleToken{}
	for i := 0; i < len(base); {
		if !isNameChar(base[i]) {
			i++
			continue
		}
		j := i
		for j < len(base) && isNameChar(base[j]) {
			j++
		}
		out = append(out, subtitleToken{text: base[i:j], start: i, end: j})
		i = j
	}
	return out
}

// subtitleLanguageToken reads the language from the metadata that follows the
// last episode marker, and says which token carried it.
func subtitleLanguageToken(tokens []subtitleToken) (language string, at int) {
	start := 0
	for i, tok := range tokens {
		if episodeToken(tok.text) {
			start = i + 1
		}
	}
	at = -1
	for i := start; i < len(tokens); i++ {
		code, known := subtitleLanguages[strings.ToLower(tokens[i].text)]
		if !known {
			continue
		}
		if language != "" && language != code {
			return "", -1 // two tags that disagree say nothing
		}
		language, at = code, i
	}
	return language, at
}

// episodeToken says whether this word is the episode marker (S01E06, E06) that
// the metadata of a name follows.
func episodeToken(tok string) bool {
	lower := strings.ToLower(tok)
	i := 0
	if i < len(lower) && lower[i] == 's' {
		i++
		for i < len(lower) && lower[i] >= '0' && lower[i] <= '9' {
			i++
		}
	}
	if i >= len(lower) || lower[i] != 'e' {
		return false
	}
	i++
	digits := 0
	for i < len(lower) && lower[i] >= '0' && lower[i] <= '9' {
		i++
		digits++
	}
	return digits > 0 && i == len(lower)
}

// subtitleEpisodeName is the name of the episode a subtitle belongs to, with the
// language word taken out. The word is a property of the file, not of the series:
// "The.Gift.S01E06.arabic" is the same series as "The.Gift.S01E06", and leaving
// it in would file the Arabic subtitle under a series of its own that no video
// is ever part of.
func subtitleEpisodeName(name string) string {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	tokens := subtitleTokens(base)
	_, at := subtitleLanguageToken(tokens)
	if at < 0 {
		return base
	}
	tok := tokens[at]
	// Take the word out with one separator beside it, so the name keeps its
	// shape: "Show.S01E06.ar" becomes "Show.S01E06", not "Show.S01E06.".
	// The token's own offset is used, not the first match in the string: a title
	// that happens to spell the same word ("DUMMY.Ar.Name.S01E06.ar") must keep
	// its title and lose only the tag at the end.
	lower := strings.ToLower(base)
	k := tok.end
	for k < len(base) && !isNameChar(lower[k]) {
		k++
	}
	if k > tok.end {
		return base[:tok.start] + base[k:]
	}
	start := tok.start
	for start > 0 && !isNameChar(lower[start-1]) {
		start--
	}
	return base[:start] + base[tok.end:]
}

// isNameChar is the same split the language lookup uses: a name is words
// separated by anything that is not a letter or a digit.
func isNameChar(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9'
}
