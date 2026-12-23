package titles

import "testing"

// Two copies of one episode are the case this exists for: a channel posts the
// same episode again, spelled slightly differently, and the second copy has to
// land under the series that is already there instead of starting a second one.
func TestASecondCopyJoinsTheSeriesThatExists(t *testing.T) {
	english := NewClusters([]Series{{Key: "al hayba", Title: "Al Hayba"}})
	for _, title := range []string{"Al Hayba", "AlHayba", "AL HAYBA", "Al Hayba."} {
		if got := english.Resolve(title); got != "al hayba" {
			t.Fatalf("%q resolved to %q, want the existing series", title, got)
		}
	}
	// The Arabic spelling clusters with itself. Joining it to the English series
	// is the title bridge, which needs a provider to say they are the same show.
	arabic := NewClusters([]Series{{Key: "الهيبه", Title: "الهيبة"}})
	for _, title := range []string{"الهيبة", "الهيبه", "الهيبة "} {
		if got := arabic.Resolve(title); got != "الهيبه" {
			t.Fatalf("%q resolved to %q, want the existing series", title, got)
		}
	}
}

func TestTwoCopiesOfOneEpisodeMakeOneSeries(t *testing.T) {
	// The first copy is the only series there is; the second spelling arrives
	// after it and must join it.
	clusters := NewClusters(nil)
	first := clusters.Resolve("Al Hayba")
	second := clusters.Resolve("AlHayba")
	if first == "" || first != second {
		t.Fatalf("two copies of one episode made %q and %q", first, second)
	}
}

func TestDifferentSeriesStayApart(t *testing.T) {
	cases := []struct{ a, b string }{
		{"Al Hayba", "Al Hayba 2"},        // a sequel is its own series
		{"The Office", "The Office 2021"}, // a remake carries its year
		{"Al Hayba", "Al Nehaya"},         // one word apart is a different show
		{"الهيبة", "الهيبة الحلقة 3"},
	}
	for _, tc := range cases {
		clusters := NewClusters([]Series{{Key: Key(tc.a), Title: tc.a}})
		if got := clusters.Resolve(tc.b); got == Key(tc.a) {
			t.Fatalf("%q was fused into %q", tc.b, tc.a)
		}
	}
}

func TestAGenericWordNeverAbsorbsASeries(t *testing.T) {
	for _, word := range []string{"جودة", "hd", "مسلسل"} {
		clusters := NewClusters([]Series{{Key: Key(word), Title: word}})
		if got := clusters.Resolve("Al Hayba"); got == Key(word) {
			t.Fatalf("%q absorbed a series", word)
		}
		// And the other way round: a real series is not absorbed by a post that
		// names only its quality.
		clusters = NewClusters([]Series{{Key: "al hayba", Title: "Al Hayba"}})
		if got := clusters.Resolve(word); got == "al hayba" {
			t.Fatalf("%q was read as a spelling of Al Hayba", word)
		}
	}
}

func TestExactSpellingIsExact(t *testing.T) {
	clusters := NewClusters([]Series{{Key: "al hayba", Title: "Al Hayba"}})
	if got := clusters.Resolve("Al Hayba"); got != "al hayba" {
		t.Fatalf("the same spelling resolved to %q", got)
	}
	if got := clusters.Resolve("   "); got != "" {
		t.Fatalf("nothing resolved to %q", got)
	}
}

// The same misspelling twice is what a channel posting one variant twice looks
// like. It joined the series on the first call, so it has to answer with that
// series on the second - a test that resolves each spelling once cannot see a
// function that changes its answer on the second call.
func TestTheSameMisspellingTwiceStaysOneSeries(t *testing.T) {
	clusters := NewClusters([]Series{{Key: "al hayba", Title: "Al Hayba"}})
	first := clusters.Resolve("Al Haybaa")
	second := clusters.Resolve("Al Haybaa")
	third := clusters.Resolve("AL HAYBAA")
	if first != "al hayba" || second != first || third != first {
		t.Fatalf("the same misspelling made %q, %q and %q", first, second, third)
	}
}
