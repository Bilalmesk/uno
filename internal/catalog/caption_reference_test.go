package catalog

import (
	"encoding/json"
	"os"
	"testing"
)

// What a caption calls the film, checked against the reference parser Bilal's
// scripts carry. The reference answers came from running the script's own
// _extract_movie_title over these captions; where the script keeps a token that
// is not part of a name (a year, a release group, "مترجم اون لاين") the
// expectation here is the name without it, and the comment says so. A caption
// that drags trailing words into the title is the defect this guards: a film
// called The Gift must not become "The Gift YTS" or "The Gift قصة مشوق".
type captionCase struct {
	Caption string `json:"caption"`
	Title   string `json:"title"`
	Note    string `json:"note,omitempty"`
}

func TestCaptionTitlesMatchTheReference(t *testing.T) {
	raw, err := os.ReadFile("testdata/captions.json")
	if err != nil {
		t.Fatalf("reading the fixture: %v", err)
	}
	var cases []captionCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatalf("parsing the fixture: %v", err)
	}
	if len(cases) < 20 {
		t.Fatalf("the fixture has %d captions; a guard this narrow would miss the shapes it exists for", len(cases))
	}
	for _, c := range cases {
		got := Parse(c.Caption, "").Title
		if got != c.Title {
			t.Errorf("caption %q\n  got  %q\n  want %q\n  %s", c.Caption, got, c.Title, c.Note)
		}
	}
}
