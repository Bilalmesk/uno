package download

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestEpisodeLandsInTheSeriesFolderWithSeasonAndEpisode(t *testing.T) {
	root := "/home/bilal/Downloads/Telegram"
	dir := SeriesDir(root, "The Gift")
	got := filepath.Join(dir, EpisodeName("The Gift", 1, 2, ".mp4"))
	want := filepath.Join(root, "The Gift", "The Gift S01E02.mp4")
	if got != want {
		t.Fatalf("episode path = %q, want %q", got, want)
	}
}

func TestSeasonAndEpisodeArePadded(t *testing.T) {
	cases := []struct {
		season, episode int
		want            string
	}{
		{1, 2, "The Gift S01E02.mp4"},
		{9, 9, "The Gift S09E09.mp4"},
		{10, 11, "The Gift S10E11.mp4"},
		{0, 0, "The Gift S00E00.mp4"},
		// Past two digits nothing is cut: a season 100 is season 100.
		{100, 123, "The Gift S100E123.mp4"},
	}
	for _, c := range cases {
		if got := EpisodeName("The Gift", c.season, c.episode, ".mp4"); got != c.want {
			t.Fatalf("EpisodeName(%d, %d) = %q, want %q", c.season, c.episode, got, c.want)
		}
	}
}

func TestEpisodeSortsCorrectlyAsText(t *testing.T) {
	// The padding exists so a plain alphabetical sort is an episode order.
	names := []string{
		EpisodeName("Show", 1, 10, ".mp4"),
		EpisodeName("Show", 1, 2, ".mp4"),
		EpisodeName("Show", 1, 1, ".mp4"),
	}
	sorted := []string{names[2], names[1], names[0]}
	for i := 1; i < len(sorted); i++ {
		if !(sorted[i-1] < sorted[i]) {
			t.Fatalf("%q does not sort before %q", sorted[i-1], sorted[i])
		}
	}
}

func TestMovieLandsInTheDownloadFolderWithNoFolderOfItsOwn(t *testing.T) {
	root := "/home/bilal/Downloads/Telegram"
	got := filepath.Join(MovieDir(root), MovieName("The Gift", ".mp4"))
	want := filepath.Join(root, "The Gift.mp4")
	if got != want {
		t.Fatalf("movie path = %q, want %q", got, want)
	}
}

func TestPlainDownloadKeepsItsOwnNameAndIsNeverCalledVideo(t *testing.T) {
	root := "/home/bilal/Downloads/Telegram"
	if got := filepath.Join(root, PlainName("clip.mp4", "user:1/42", ".mp4")); got != filepath.Join(root, "clip.mp4") {
		t.Fatalf("plain name = %q, want clip.mp4", got)
	}
	// A message with no file name at all: the word video is what this rule
	// exists to stop, so the name is built from the media id instead.
	got := PlainName("video", "user:1/42", ".mp4")
	if strings.EqualFold(got, "video.mp4") || strings.HasPrefix(strings.ToLower(got), "video.") {
		t.Fatalf("plain name = %q, which is the name the owner complained about", got)
	}
	if !strings.HasPrefix(got, "telegram-") || !strings.HasSuffix(got, ".mp4") {
		t.Fatalf("plain name = %q, want a telegram-<id>.mp4 fallback", got)
	}
	// Two nameless files must not collide.
	other := PlainName("", "user:1/43", ".mp4")
	if other == got {
		t.Fatalf("two nameless files got the same name: %q", got)
	}
}

func TestWindowsRefusesNothingWeHandIt(t *testing.T) {
	// Every character Windows reserves, plus the trailing dot and space it
	// silently loses, plus a name that is nothing but reserved characters.
	cases := []struct{ in, want string }{
		{`The Gift: Part 2?.mp4`, "The Gift- Part 2-.mp4"},
		{`Who*Is*It.mp4`, "Who-Is-It.mp4"},
		{`A "quoted" title.mp4`, "A -quoted- title.mp4"},
		{`Back\slash/forward.mp4`, "Back-slash-forward.mp4"},
		{`Trailing dots...mp4`, "Trailing dots.mp4"},
		{`Trailing space .mp4`, "Trailing space.mp4"},
		{`|||.mp4`, "file.mp4"},
	}
	for _, c := range cases {
		base, ext := splitExt(c.in)
		got := SafeFile(base, ext)
		if got != c.want {
			t.Fatalf("SafeFile(%q) = %q, want %q", c.in, got, c.want)
		}
		for _, bad := range []string{`/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|`} {
			if strings.Contains(got, bad) {
				t.Fatalf("SafeFile(%q) = %q still contains %q", c.in, got, bad)
			}
		}
		if strings.HasSuffix(got, ".") || strings.HasSuffix(got, " ") {
			t.Fatalf("SafeFile(%q) = %q ends with a character Windows drops", c.in, got)
		}
	}
}

func TestSeriesFolderIsSanitisedToo(t *testing.T) {
	root := "/downloads"
	got := SeriesDir(root, "The Gift: Season?")
	want := filepath.Join(root, "The Gift- Season-")
	if got != want {
		t.Fatalf("series dir = %q, want %q", got, want)
	}
}

// The naming rules above are new; the identity path the Vault already uses is
// not. These pin what it produces today, literally, so a change to a sanitiser
// or a separator shows up here as a moved path rather than as downloads landing
// somewhere nobody expected after a release.
func TestExistingDownloadPathsDoNotMove(t *testing.T) {
	dir := "/home/bilal/Downloads/Telegram"
	cases := []struct {
		mediaID  string
		fileID   int64
		name     string
		variant  string
		wantPath string
	}{
		{"chat:9|101", 555, "الحلقة 1", "1080p", filepath.Join(dir, "doc-555", "الحلقة 1.1080p.part")},
		{"chat:9|101", 0, "The Gift", "720p", filepath.Join(dir, "media-5fba732db8ffb460", "The Gift.720p.part")},
		{"user:1/42", 999, "The Gift: Part 2?", "", filepath.Join(dir, "doc-999", "The Gift- Part 2-.part")},
	}
	for _, c := range cases {
		if got := Path(dir, c.mediaID, c.fileID, c.name, c.variant); got != c.wantPath {
			t.Fatalf("Path(%q, %d, %q, %q) = %q, want %q - an existing download moved", c.mediaID, c.fileID, c.name, c.variant, got, c.wantPath)
		}
	}
}
