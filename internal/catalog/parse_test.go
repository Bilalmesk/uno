package catalog

import "testing"

// Every caption here is a shape a real channel uses. The point of the table is
// that a rule change has to face all of them at once, including the ones that
// are there to be refused.
func TestParseReadsTheShapesChannelsActuallyUse(t *testing.T) {
	cases := []struct {
		name    string
		caption string
		file    string
		want    Item
	}{
		{
			name: "latin pair in a file name",
			file: "The.Sniffer.S01E01.1080p.WEB-DL.x265-GROUP.mkv",
			want: Item{Kind: KindEpisode, Title: "The Sniffer", Season: 1, Episode: 1, Quality: "1080p", Source: "WEB-DL"},
		},
		{
			name: "latin pair with a season range",
			file: "Some.Show.S02.E01-E13.720p.HDTV.mkv",
			want: Item{Kind: KindEpisode, Title: "Some Show", Season: 2, Episode: 1, EpisodeEnd: 13, Quality: "720p", Source: "HDTV"},
		},
		{
			name:    "latin x form",
			caption: "Episode 4 of season 3: 3x04",
			want:    Item{Kind: KindEpisode, Season: 3, Episode: 4},
		},
		{
			name:    "arabic episode and season with the taa marbuta",
			caption: "مسلسل أوراق الموت الموسم الاول الحلقة 6",
			want:    Item{Kind: KindEpisode, Title: "أوراق الموت", Season: 1, Episode: 6},
		},
		{
			name:    "arabic episode written with a haa",
			caption: "مسلسل الهيبة الحلقه 12",
			want:    Item{Kind: KindEpisode, Title: "الهيبة", Episode: 12},
		},
		{
			name:    "arabic episode with a colon and no space",
			caption: "مسلسل قيامة ارطغرل حلقة:8",
			want:    Item{Kind: KindEpisode, Title: "قيامة ارطغرل", Episode: 8},
		},
		{
			name:    "arabic episode with a full stop",
			caption: "مسلسل رامو الحلقه.7",
			want:    Item{Kind: KindEpisode, Title: "رامو", Episode: 7},
		},
		{
			name:    "tatweel inside the marker",
			caption: "مسلسل زهرة القمر حلقــــة 12",
			want:    Item{Kind: KindEpisode, Title: "زهرة القمر", Episode: 12},
		},
		{
			name:    "arabic-indic digits",
			caption: "مسلسل زهرة القمر الحلقة ١٢",
			want:    Item{Kind: KindEpisode, Title: "زهرة القمر", Episode: 12},
		},
		{
			name:    "two episodes in one caption",
			caption: "مسلسل الهيبة الحلقه 21و22",
			want:    Item{Kind: KindEpisode, Title: "الهيبة", Episode: 21, EpisodeEnd: 22},
		},
		{
			name:    "two episodes with a dash",
			caption: "مسلسل الهيبة الحلقة 14 - 15",
			want:    Item{Kind: KindEpisode, Title: "الهيبة", Episode: 14, EpisodeEnd: 15},
		},
		{
			// The trap: 1080 is a resolution, not episode 1080.
			name:    "quality tail must not become an episode",
			caption: "مسلسل الهيبة الحلقة 7 - 1080p",
			want:    Item{Kind: KindEpisode, Title: "الهيبة", Episode: 7, Quality: "1080p"},
		},
		{
			name:    "season ordinal as a word",
			caption: "مسلسل المختار الموسم الثالث الحلقة 2",
			want:    Item{Kind: KindEpisode, Title: "المختار", Season: 3, Episode: 2},
		},
		{
			name:    "arabic film with a year",
			caption: "فيلم الأمسية 2023 مترجم",
			want:    Item{Kind: KindMovie, Title: "الأمسية", Year: 2023},
		},
		{
			name:    "arabic film with quality and source",
			caption: "فيلم الليل 2021 مترجم 720p WEB-DL",
			want:    Item{Kind: KindMovie, Title: "الليل", Year: 2021, Quality: "720p", Source: "WEB-DL"},
		},
		{
			name: "hdr",
			file: "Dune.2021.2160p.UHD.BluRay.HDR.x265.mkv",
			want: Item{Kind: KindMovie, Title: "Dune", Year: 2021, Quality: "2160p", Source: "BLURAY", HDR: true},
		},
		{
			name: "subtitle file name carries the language but the title stays",
			file: "The.Sniffer.S01E01.arabic.srt",
			want: Item{Kind: KindEpisode, Title: "The Sniffer", Season: 1, Episode: 1},
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := Parse(c.caption, c.file)
			if got.Kind != c.want.Kind {
				t.Fatalf("kind is %q, want %q (%+v)", got.Kind, c.want.Kind, got)
			}
			if c.want.Title != "" && got.Title != c.want.Title {
				t.Fatalf("title is %q, want %q (%+v)", got.Title, c.want.Title, got)
			}
			if c.want.Season != 0 && got.Season != c.want.Season {
				t.Fatalf("season is %d, want %d (%+v)", got.Season, c.want.Season, got)
			}
			if c.want.Episode != 0 && got.Episode != c.want.Episode {
				t.Fatalf("episode is %d, want %d (%+v)", got.Episode, c.want.Episode, got)
			}
			if c.want.EpisodeEnd != 0 && got.EpisodeEnd != c.want.EpisodeEnd {
				t.Fatalf("episode end is %d, want %d (%+v)", got.EpisodeEnd, c.want.EpisodeEnd, got)
			}
			if c.want.Quality != "" && got.Quality != c.want.Quality {
				t.Fatalf("quality is %q, want %q (%+v)", got.Quality, c.want.Quality, got)
			}
			if c.want.Source != "" && got.Source != c.want.Source {
				t.Fatalf("source is %q, want %q (%+v)", got.Source, c.want.Source, got)
			}
			if c.want.Year != 0 && got.Year != c.want.Year {
				t.Fatalf("year is %d, want %d (%+v)", got.Year, c.want.Year, got)
			}
			if c.want.HDR != got.HDR {
				t.Fatalf("hdr is %v, want %v", got.HDR, c.want.HDR)
			}
		})
	}
}

// An empty or meaningless caption must not invent a series.
func TestParseRefusesToGuessFromNothing(t *testing.T) {
	for _, c := range []struct{ caption, file string }{
		{"", ""},
		{"👍", ""},
		{"new upload", ""},
	} {
		got := Parse(c.caption, c.file)
		if got.Kind != KindUnknown {
			t.Fatalf("%q read as %q (%+v), want unknown", c.caption, got.Kind, got)
		}
		if got.Confidence > 0.35 {
			t.Fatalf("%q came back with confidence %.2f, which is too sure of nothing", c.caption, got.Confidence)
		}
	}
}

// Dot found this one on #403: a resolution after a dash was read as the end of
// an episode range, so "S01E07 - 720p" stored a pack ending at episode 720.
// The quality stays metadata and the pack stays one episode.
func TestParseLatinEpisodeDoesNotReadResolutionAsPack(t *testing.T) {
	for _, quality := range []string{"720p", "1080p", "4k"} {
		t.Run(quality, func(t *testing.T) {
			got := Parse("Example Show S01E07 - "+quality, "")
			if got.Kind != KindEpisode || got.Season != 1 || got.Episode != 7 || got.EpisodeEnd != 0 || got.Quality != quality || got.Title != "Example Show" {
				t.Fatalf("got %+v, want Example Show, S01E07 only, %s", got, quality)
			}
		})
	}
}
