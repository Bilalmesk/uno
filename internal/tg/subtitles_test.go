package tg

import "testing"

// A subtitle is recognised by what the file is called, and its language only
// when the name says so: a language shown beside a file is a fact, so a name
// that does not say leaves it empty rather than guessing.
func TestSubtitleFilesAreRecognisedByName(t *testing.T) {
	cases := []struct {
		name     string
		language string
		isSub    bool
	}{
		{"The.Gift.S01E06.1080p.WEB-DL.srt", "", true},
		{"The.Gift.S01E06.ar.srt", "ar", true},
		{"The.Gift.S01E06.ara.vtt", "ar", true},
		{"The Gift S01E06 arabic.ass", "ar", true},
		{"The.Gift.S01E06.EN.srt", "en", true},
		{"The.Gift.S01E06.fre.sub", "fr", true},
		{"The.Gift.S01E06.1080p.WEB-DL.mkv", "", false},
		{"The.Gift.S01E06.srt.jpg", "", false},
		{"", "", false},
	}
	for _, c := range cases {
		language, isSub := subtitleFile(c.name)
		if isSub != c.isSub || language != c.language {
			t.Fatalf("%q = %q/%v, want %q/%v", c.name, language, isSub, c.language, c.isSub)
		}
	}
}
