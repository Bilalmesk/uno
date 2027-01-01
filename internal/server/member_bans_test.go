package server

import (
	"strings"
	"testing"
)

func TestMemberBanRequiresExplicitDurationAndChoice(t *testing.T) {
	const prefix = `{"account_id":"7","peer":"channel:5","user":"user:12","revision":"handle",`
	for _, tc := range []struct {
		suffix string
		valid  bool
	}{
		{`"action":"ban","hours":24}`, true}, {`"action":"ban","hours":0}`, true}, {`"action":"unban","hours":0}`, true},
		{`"action":"ban"}`, false}, {`"action":"ban","hours":null}`, false}, {`"action":"ban","hours":-1}`, false}, {`"action":"ban","hours":24,"hours":0}`, false},
		{`"action":"unban","hours":24}`, false}, {`"action":"add","hours":0}`, false}, {`"action":"ban","hours":24,"user":"user:8"}`, false},
	} {
		if _, ok := readBanDecision(strings.NewReader(prefix + tc.suffix)); ok != tc.valid {
			t.Fatal(tc.suffix)
		}
	}
}
