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
		// A title is a title: "Ar" is a name as readily as it is Arabic, so only
		// the metadata after the episode marker is read.
		{"DUMMY.Ar.Name.S01E06.srt", "", true},
		// Two tags that disagree say nothing.
		{"The.Gift.S01E06.ar.en.srt", "", true},
		{"The.Gift.S01E06.zz.srt", "", true},
		// With no episode marker the whole name is metadata, which is how a
		// subtitle posted on its own is named.
		{"Arabic subtitles.srt", "ar", true},
	}
	for _, c := range cases {
		language, isSub := subtitleFile(c.name)
		if isSub != c.isSub || language != c.language {
			t.Fatalf("%q = %q/%v, want %q/%v", c.name, language, isSub, c.language, c.isSub)
		}
	}
}

// The language word is a property of the file, not of the series: an Arabic
// subtitle has to file under the same series as the video it belongs to, or the
// Vault counts a series nobody ever posted a video to.
func TestASubtitlesLanguageDoesNotEnterTheSeriesName(t *testing.T) {
	cases := map[string]string{
		"The.Gift.S01E06.arabic.srt": "The.Gift.S01E06",
		"The.Gift.S01E06.ar.srt":     "The.Gift.S01E06",
		"The Gift S01E06 arabic.ass": "The Gift S01E06",
		"The.Gift.S01E06.eng.vtt":    "The.Gift.S01E06",
		"The.Gift.S01E06.1080p.srt":  "The.Gift.S01E06.1080p",
		"The.Gift.S01E06.srt":        "The.Gift.S01E06",
		"DUMMY.Ar.Name.S01E06.srt":   "DUMMY.Ar.Name.S01E06",
		// The tag at the end goes, the title's own word stays.
		"DUMMY.Ar.Name.S01E06.ar.srt": "DUMMY.Ar.Name.S01E06",
	}
	for name, want := range cases {
		if got := subtitleEpisodeName(name); got != want {
			t.Fatalf("%q parses as %q, want %q", name, got, want)
		}
	}
}
