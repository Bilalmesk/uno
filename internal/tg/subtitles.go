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

// subtitleLanguages are the language tags a subtitle name carries in practice.
// The longest tag wins, so ".ara." is not read as ".ar." followed by a stray
// letter, and an unknown tag leaves the language empty rather than guessing.
var subtitleLanguages = []struct {
	code string
	tags []string
}{
	{"ar", []string{".ar.", ".ara.", ".arb.", "_ar.", "_ara.", ".arabic.", ".ar.srt", ".ar.vtt"}},
	{"en", []string{".en.", ".eng.", "_en.", "_eng.", ".english."}},
	{"fr", []string{".fr.", ".fre.", ".fra.", "_fr.", ".french."}},
	{"es", []string{".es.", ".spa.", "_es.", ".spanish."}},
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
	for _, known := range subtitleLanguages {
		for _, tag := range known.tags {
			if strings.Contains(lower, tag) {
				return known.code, true
			}
		}
	}
	return "", true
}
