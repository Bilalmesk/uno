package catalog

import "testing"

// Every spelling of one name has to land on one key, or a season splits in two.
func TestSeriesKeyGroupsTheSpellingsChannelsUse(t *testing.T) {
	groups := [][]string{
		{"The Sniffer", "the.sniffer", "THE  SNIFFER", "The-Sniffer"},
		{"أوراق الموت", "اوراق الموت", "أوراق الموت", "أوراق  الموت"},
		{"الهيبة", "الهيبه", "الهيبـة"},
		{"قيامة ارطغرل", "قيامة أرطغرل", "قيامة ارطغرل"},
	}
	for _, group := range groups {
		key := SeriesKey(group[0])
		if key == "" {
			t.Fatalf("%q produced an empty key", group[0])
		}
		for _, other := range group[1:] {
			if got := SeriesKey(other); got != key {
				t.Fatalf("%q gives %q, but %q gives %q", other, got, group[0], key)
			}
		}
	}
}

// Two different series must not collide, which is the other half of the same
// rule.
func TestSeriesKeyKeepsDifferentSeriesApart(t *testing.T) {
	pairs := [][2]string{
		{"الهيبة", "الهيبة الحصاد"},
		{"The Sniffer", "The Sinner"},
		{"Dune", "Dune Part Two"},
	}
	for _, p := range pairs {
		if SameSeries(p[0], p[1]) {
			t.Fatalf("%q and %q were treated as the same series", p[0], p[1])
		}
	}
}

func TestSeriesKeyOfNothingIsEmpty(t *testing.T) {
	for _, in := range []string{"", "   ", "...", "﴾﴿"} {
		if got := SeriesKey(in); got != "" {
			t.Fatalf("%q gave key %q, want empty", in, got)
		}
	}
}
