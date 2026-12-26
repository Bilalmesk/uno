package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

// A row asks for a preview, never the photograph. That held only for photos
// Telegram returns with a size inside a 320 box: for the rest the fallback was
// the largest size, so a row decoded the full picture. These cases pin the rule
// - the largest size inside 320 when there is one, and otherwise the smallest
// size that still covers the row's width.
func TestPhotoPreviewIsNeverTheLargestWhenNothingFits320(t *testing.T) {
	photo := func(sizes ...tg.PhotoSizeClass) *tg.MessageMediaPhoto {
		return &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1, Sizes: sizes}}
	}
	cases := []struct {
		name string
		size *tg.MessageMediaPhoto
		want string
	}{
		{
			name: "a size inside 320 wins, largest of those",
			size: photo(
				&tg.PhotoSize{Type: "s", W: 160, H: 120, Size: 900},
				&tg.PhotoSize{Type: "m", W: 320, H: 240, Size: 4000},
				&tg.PhotoSize{Type: "x", W: 800, H: 600, Size: 40000},
			),
			want: "m",
		},
		{
			name: "nothing inside 320: the smallest that covers a row, not the largest",
			size: photo(
				&tg.PhotoSize{Type: "x", W: 800, H: 600, Size: 40000},
				&tg.PhotoSize{Type: "y", W: 1600, H: 1200, Size: 200000},
			),
			want: "x",
		},
		{
			name: "one size only: the photograph is the best there is",
			size: photo(&tg.PhotoSize{Type: "y", W: 1600, H: 1200, Size: 200000}),
			want: "y",
		},
		{
			// The band the two rules used to miss: 500 is past the 320 box and
			// 400 is under the row, so neither rule took it and the row pulled
			// the whole photograph.
			name: "a portrait between the two rules: the tall size is the preview",
			size: photo(
				&tg.PhotoSize{Type: "m", W: 400, H: 500, Size: 14000},
				&tg.PhotoSize{Type: "y", W: 800, H: 1000, Size: 39000},
			),
			want: "m",
		},
		{
			name: "a portrait with nothing wide enough: the largest smaller size",
			size: photo(
				&tg.PhotoSize{Type: "m", W: 320, H: 400, Size: 12000},
				&tg.PhotoSize{Type: "y", W: 800, H: 1000, Size: 39000},
			),
			want: "m",
		},
		{
			name: "sizes narrower than a row: the widest is the best there is",
			size: photo(
				&tg.PhotoSize{Type: "s", W: 160, H: 120, Size: 900},
				&tg.PhotoSize{Type: "n", W: 300, H: 200, Size: 3000},
			),
			want: "n",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			kind, info := mediaFromTG(c.size)
			if kind != "photo" {
				t.Fatalf("kind = %q, want photo", kind)
			}
			if info.PreviewType != c.want {
				t.Fatalf("PreviewType = %q, want %q", info.PreviewType, c.want)
			}
		})
	}
}

// The preview is one selector and the viewer's photograph is another. This
// refactors both, so the case that would go wrong quietly is the viewer's: the
// row must still open the largest size, with its own dimensions and bytes, in
// whatever order Telegram lists them.
func TestPhotoPreviewLeavesTheViewersPhotographAlone(t *testing.T) {
	photo := func(sizes ...tg.PhotoSizeClass) *tg.MessageMediaPhoto {
		return &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1, Sizes: sizes}}
	}
	small := &tg.PhotoSize{Type: "s", W: 160, H: 120, Size: 900}
	medium := &tg.PhotoSize{Type: "m", W: 320, H: 240, Size: 4000}
	// A progressive size carries its byte count as a list of partial sizes; the
	// last one is what the file weighs.
	progressive := &tg.PhotoSizeProgressive{Type: "y", W: 1280, H: 960, Sizes: []int{20000, 92000}}
	full := &tg.PhotoSize{Type: "x", W: 800, H: 600, Size: 40000}
	cases := []struct {
		name  string
		size  *tg.MessageMediaPhoto
		want  string
		w, h  int
		bytes int64
	}{
		{"listed small to large", photo(small, medium, full), "x", 800, 600, 40000},
		{"listed large to small", photo(full, medium, small), "x", 800, 600, 40000},
		{"a progressive size is the photograph", photo(small, medium, progressive), "y", 1280, 960, 92000},
		{"a portrait and its tall preview", photo(
			&tg.PhotoSize{Type: "m", W: 400, H: 500, Size: 14000},
			&tg.PhotoSize{Type: "y", W: 800, H: 1000, Size: 39000},
		), "y", 800, 1000, 39000},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			kind, info := mediaFromTG(c.size)
			if kind != "photo" {
				t.Fatalf("kind = %q, want photo", kind)
			}
			if info.ThumbType != c.want || info.W != c.w || info.H != c.h || info.Size != c.bytes {
				t.Fatalf("viewer's photograph = %s %dx%d %d bytes, want %s %dx%d %d",
					info.ThumbType, info.W, info.H, info.Size, c.want, c.w, c.h, c.bytes)
			}
		})
	}
}

// A photo is counted, not logged. This asserts the per-photo path writes
// nothing at all: observe answers "not due" for every photo until the counter
// reaches its interval, so an edit that starts printing per photo fails here
// rather than in someone's daily driver.
func TestPhotoSizesCountWithoutLoggingEachPhoto(t *testing.T) {
	c := &photoSizeCounters{}
	for i := 1; i < photoStatsEvery; i++ {
		line, due := c.observe(1600, 1200, 0, 0, 0, false)
		if due || line != "" {
			t.Fatalf("photo %d of %d produced a line: %q", i, photoStatsEvery, line)
		}
	}
	line, due := c.observe(1600, 1200, 320, 240, 4000, true)
	if !due {
		t.Fatalf("the %dth photo produced no summary", photoStatsEvery)
	}
	want := "uno: photos n=200 preview=1 none=199 full=1600x1200 preview=320x240 bytes=4000"
	if line != want {
		t.Fatalf("summary = %q, want %q", line, want)
	}
}

// photoPreviewSize answers the dimensions of the size a preview will use.
func TestPhotoPreviewSizeAnswersNumbersOnly(t *testing.T) {
	sizes := []tg.PhotoSizeClass{
		&tg.PhotoSize{Type: "m", W: 320, H: 240, Size: 4000},
		&tg.PhotoSize{Type: "x", W: 800, H: 600, Size: 40000},
	}
	w, h, bytes := photoPreviewSize(sizes, "m")
	if w != 320 || h != 240 || bytes != 4000 {
		t.Fatalf("photoPreviewSize(m) = %dx%d/%d, want 320x240/4000", w, h, bytes)
	}
	if w, h, bytes := photoPreviewSize(sizes, ""); w != 0 || h != 0 || bytes != 0 {
		t.Fatalf("photoPreviewSize with no preview = %dx%d/%d, want zeroes", w, h, bytes)
	}
}
