package tg

import (
	"strings"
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
			name: "one size only: it is the smallest that covers a row",
			size: photo(&tg.PhotoSize{Type: "y", W: 1600, H: 1200, Size: 200000}),
			want: "y",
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

// The log line carries numbers, not a formatted list: the rule that keeps
// content out of the log refuses a string, and a size list is dimensions and
// byte counts. This pins what the line can say, so an edit that starts printing
// something else fails here rather than in a pasted bug report.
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
