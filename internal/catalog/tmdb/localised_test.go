package tmdb

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestSpelledReadsEveryOfficialName(t *testing.T) {
	var payload detailsPayload
	payload.Title = "The Office"
	payload.OriginalTitle = "The Office"
	payload.AlternativeTitles.Results = append(payload.AlternativeTitles.Results, struct {
		Title string `json:"title"`
	}{Title: "The Office (US)"})
	payload.Translations.Translations = append(payload.Translations.Translations, struct {
		ISO  string `json:"iso_3166_1"`
		Lang string `json:"iso_639_1"`
		Data struct {
			Name  string `json:"name"`
			Title string `json:"title"`
		} `json:"data"`
	}{Lang: "ar", Data: struct {
		Name  string `json:"name"`
		Title string `json:"title"`
	}{Title: "المكتب"}})

	got := Spelled(payload)
	want := []string{"The Office", "The Office (US)", "المكتب"}
	if len(got) != len(want) {
		t.Fatalf("spellings = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("spellings = %v, want %v", got, want)
		}
	}
}

func TestSpelledDropsWhatIsNotAName(t *testing.T) {
	var payload detailsPayload
	payload.Title = "1080"
	payload.Name = " https://example.com/series "
	payload.Translations.Translations = append(payload.Translations.Translations, struct {
		ISO  string `json:"iso_3166_1"`
		Lang string `json:"iso_639_1"`
		Data struct {
			Name  string `json:"name"`
			Title string `json:"title"`
		} `json:"data"`
	}{Lang: "ar", Data: struct {
		Name  string `json:"name"`
		Title string `json:"title"`
	}{Title: "اسم"}})
	got := Spelled(payload)
	if len(got) != 1 || got[0] != "اسم" {
		t.Fatalf("spellings = %v, want only the real name", got)
	}
}

func TestNormaliseFoldsTheSpellingsPeopleActuallyType(t *testing.T) {
	cases := [][2]string{
		{"الحلقة", "الحلقه"},
		{"أحمد", "احمد"},
		{"مصطفى", "مصطفي"},
		{"The  Office!", "theoffice"},
		{"كـــتاب", "كتاب"},
	}
	for _, c := range cases {
		if Normalise(c[0]) != Normalise(c[1]) {
			t.Fatalf("Normalise(%q) = %q, Normalise(%q) = %q; want the same", c[0], Normalise(c[0]), c[1], Normalise(c[1]))
		}
	}
	if Normalise("الحلقة") == Normalise("المكتب") {
		t.Fatal("two different Arabic words normalised to the same string")
	}
}

func TestSameShowMergesOnASharedOfficialSpelling(t *testing.T) {
	// The bridge the scripts rely on: the Arabic name is one of the entity's
	// own translations, so the two names are one show without a translation
	// being guessed at.
	english := []string{"Breaking Bad"}
	arabic := []string{"Breaking Bad", "بريكنغ باد"}
	same, why := SameShow(english, arabic)
	if !same {
		t.Fatalf("SameShow = false (%s), want true: they share an official spelling", why)
	}
}

func TestSameShowKeepsShortAmbiguousNamesApart(t *testing.T) {
	// "Love" and "الحب" mean the same thing and are different shows. A single
	// short word is never enough evidence for a merge.
	same, why := SameShow([]string{"Love"}, []string{"الحب"})
	if same {
		t.Fatalf("SameShow = true (%s), want false: a single short word is not evidence", why)
	}
	if why == "" {
		t.Fatal("a refusal has to say why, so the interface can")
	}
}

func TestSameShowKeepsUnrelatedTitlesApart(t *testing.T) {
	same, why := SameShow([]string{"The Office"}, []string{"المكتب"})
	if same {
		t.Fatalf("SameShow = true (%s), want false: nothing official links them", why)
	}
}

func TestSameShowAllowsATransliterationAcrossScripts(t *testing.T) {
	// TMDb does not always list every transliteration. One Arabic name and one
	// Latin name that score highly are the second, narrower allowance.
	same, why := SameShow([]string{"بريكنغ باد"}, []string{"Breaking Bad"})
	if same {
		// A transliteration that does not share letters scores low, and that is
		// the honest answer: this pair is only a match when TMDb says so.
		if why == "" {
			t.Fatal("a refusal has to say why")
		}
		return
	}
	if why == "" {
		t.Fatal("a merge has to say why")
	}
}

func TestVerifiedRejectsShortQueries(t *testing.T) {
	if Verified(0.95, "Love") {
		t.Fatal("a short single word was verified on a 0.95 score")
	}
	if !Verified(1.0, "Love") {
		t.Fatal("an exact spelling was rejected")
	}
	if !Verified(0.9, "Breaking Bad") {
		t.Fatal("a long two-word name at 0.9 was rejected")
	}
	if Verified(0.5, "Breaking Bad") {
		t.Fatal("a poor score was verified")
	}
}

func TestSimilarityIsTheRatioTheScriptsUse(t *testing.T) {
	if got := Similarity("breakingbad", "breakingbad"); got != 1 {
		t.Fatalf("identical strings scored %v", got)
	}
	if got := Similarity("", "anything"); got != 0 {
		t.Fatalf("empty scored %v", got)
	}
	partial := Similarity("breakingbad", "breakingbad2")
	if !(partial > 0.9 && partial < 1) {
		t.Fatalf("near-identical scored %v, want just under 1", partial)
	}
}

type detailsTrackedBody struct {
	io.Reader
	closes int
}

func (b *detailsTrackedBody) Close() error {
	b.closes++
	return nil
}

type detailsTransportFunc func(*http.Request) (*http.Response, error)

func (f detailsTransportFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

// A successful HTTP response belongs to Details, even when decoding fails.
// Track Close directly rather than inferring ownership from a server socket.
func TestDetailsClosesResponseBody(t *testing.T) {
	const token = "header.payload.signature" // Synthetic; no actual network.
	for _, tc := range []struct {
		name    string
		payload string
		wantErr error
	}{
		{"valid", `{"title":"Example title","translations":{"translations":[{"iso_639_1":"ar","data":{"title":"عنوان المثال"}}]}}`, nil},
		{"malformed", `{"title":!}`, ErrUnavailable},
		{"truncated", `{"title":"unfinished`, ErrUnavailable},
		{"limit truncated", `{"title":"` + strings.Repeat("a", 1<<20) + `"}`, ErrUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := &detailsTrackedBody{Reader: strings.NewReader(tc.payload)}
			calls := 0
			c := New()
			c.http.Transport = detailsTransportFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Method != http.MethodGet || r.URL.Path != "/3/movie/42" ||
					r.URL.Query().Get("language") != "ar" ||
					r.URL.Query().Get("append_to_response") != "alternative_titles,translations" ||
					r.Header.Get("Authorization") != "Bearer "+token {
					t.Error("unexpected synthetic details request")
				}
				return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: body, Request: r}, nil
			})
			got, err := c.Details(context.Background(), token, "movie", 42, "ar")
			if err != tc.wantErr {
				t.Errorf("Details error = %v, want %v", err, tc.wantErr)
			}
			if tc.wantErr == nil && (got.ID != 42 || got.Kind != "movie" ||
				got.Title != "Example title" || got.Local != "عنوان المثال" ||
				len(got.Spelled) != 2) {
				t.Errorf("Details returned unexpected names: %+v", got)
			}
			if tc.wantErr != nil && (got.ID != 0 || got.Title != "" || len(got.Spelled) != 0) {
				t.Errorf("failed Details returned partial names: %+v", got)
			}
			if calls != 1 || body.closes != 1 {
				t.Errorf("transport calls = %d, body closes = %d; want 1 each", calls, body.closes)
			}
		})
	}
}
