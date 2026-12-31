package server

import (
	"strings"
	"testing"
)

func TestInviteRequiresExplicitUnambiguousLimits(t *testing.T) {
	const valid = `{"account_id":"42","peer":"channel:9","hours":24,"uses":1,"approval":false,"title":"Trial"}`
	if account, peer, opts, ok := readInviteOptions(strings.NewReader(valid)); !ok || account != "42" || peer != "channel:9" || opts.Title != "Trial" || opts.Hours != 24 || opts.Uses != 1 {
		t.Fatal("lost invite settings")
	}
	for _, pair := range [][2]string{
		{`"hours":24,`, ""}, {`"hours":24`, `"hours":null`}, {`"uses":1`, `"uses":1,"uses":0`},
		{"channel:9", "user:9"}, {"false", "true"}, {"false", "null"}, {"24", "23"}, {"}", "}{}"},
	} {
		if _, _, _, ok := readInviteOptions(strings.NewReader(strings.Replace(valid, pair[0], pair[1], 1))); ok {
			t.Fatalf("accepted ambiguous invite %+v", pair)
		}
	}
}
