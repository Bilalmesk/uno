package server

import (
	"strings"
	"testing"
)

func TestReadGroupDefaultsExactFields(t *testing.T) {
	valid := `{"peer":"channel:7","account_id":"9","revision":"` + strings.Repeat("a", 64) + `","changes":["photos"]}`
	if d, ok := readDefaultEdit(strings.NewReader(valid)); !ok || d.changes[0] != "photos" {
		t.Fatal("valid request refused")
	}
	for _, s := range []string{valid + valid, strings.Replace(valid, "channel:7", "user:7", 1), strings.Replace(valid, "[\"photos\"]", "null", 1), strings.Replace(valid, "[\"photos\"]", "[]", 1), strings.Replace(valid, "{", `{"peer":"channel:3",`, 1), strings.Replace(valid, "{", `{"rights":0,`, 1)} {
		if _, ok := readDefaultEdit(strings.NewReader(s)); ok {
			t.Fatal("invalid request", s)
		}
	}
}
