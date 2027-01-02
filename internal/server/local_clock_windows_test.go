package server

import (
	"testing"
	"time"
)

func TestWindowsLocalClock(t *testing.T) {
	rows := localClock()
	if len(rows) == 0 {
		t.Fatal("no Windows clock")
	}
	for _, s := range []string{"2026-12-23T15:34:00Z", "2027-01-01T19:09:48Z"} {
		d, _ := time.Parse(time.RFC3339, s)
		offset, ok := windowsOffset(d.Unix())
		if !ok {
			t.Fatal(s)
		}
		t.Log(s, offset)
		got := int64(-1)
		for _, r := range rows {
			if r[0] <= d.Unix() {
				got = r[1]
			}
		}
		if d.Year() < time.Now().Year()+2 && got != offset {
			t.Fatal(s, got, offset)
		}
	}
}
