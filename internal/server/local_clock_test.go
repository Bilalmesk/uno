package server

import (
	"testing"
	"time"
	_ "time/tzdata"
)

func TestCasablancaClock(t *testing.T) {
	loc, err := time.LoadLocation("Africa/Casablanca")
	if err != nil {
		t.Fatal(err)
	}
	rows := clockTransitions(func(ts int64) (int64, bool) {
		_, v := time.Unix(ts, 0).In(loc).Zone()
		return int64(v), true
	}, 2027)
	for utc, want := range map[string]int64{"2025-02-23T01:59:59Z": 3600, "2025-02-23T02:00:00Z": 0, "2025-04-06T01:59:59Z": 0, "2025-04-06T02:00:00Z": 3600} {
		d, _ := time.Parse(time.RFC3339, utc)
		got := int64(-1)
		for _, r := range rows {
			if r[0] <= d.Unix() {
				got = r[1]
			}
		}
		if got != want {
			t.Errorf("%s: %d, want %d", utc, got, want)
		}
	}
}
