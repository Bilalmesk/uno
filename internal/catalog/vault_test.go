package catalog

import (
	"strings"
	"testing"
)

func TestAParsedPostBecomesAVaultRow(t *testing.T) {
	it := Parse("مسلسل أوراق الموت الموسم الاول الحلقة 6", "")
	row, ok := it.VaultItem("chat:9", 42, 700*1024*1024, "مسلسل أوراق الموت الموسم الاول الحلقة 6 1080p WEB-DL")
	if !ok {
		t.Fatalf("a real episode did not become a row: %+v", it)
	}
	if row.SeriesKey != "اوراق الموت" {
		t.Fatalf("series key is %q", row.SeriesKey)
	}
	if row.Season != 1 || row.Episode != 6 || row.MsgID != 42 || row.Size == 0 {
		t.Fatalf("row is %+v", row)
	}
	if len([]rune(row.Label)) > LabelChars {
		t.Fatalf("label is %d runes, want at most %d", len([]rune(row.Label)), LabelChars)
	}
}

// A post that names nothing must not become a row, or the vault fills with
// entries nobody can use.
func TestAPostWithNoTitleIsNotARow(t *testing.T) {
	for _, caption := range []string{"", "👍", "new upload", "🔴 LIVE"} {
		it := Parse(caption, "")
		if row, ok := it.VaultItem("chat:9", 1, 0, caption); ok {
			t.Fatalf("%q became a row: %+v", caption, row)
		}
	}
}

func TestShortenKeepsWholeCharacters(t *testing.T) {
	text := strings.Repeat("مسلسل ", 40)
	got := Shorten(text, 10)
	if n := len([]rune(got)); n > 10 {
		t.Fatalf("shortened to %d runes, want at most 10", n)
	}
	if strings.HasSuffix(got, "مسل") == false && got == "" {
		t.Fatalf("shortening lost everything: %q", got)
	}
}
