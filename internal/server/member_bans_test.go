package server

import (
	"strings"
	"testing"
)

func TestRestrictionRequiresFiniteDurationAndExplicitActions(t *testing.T) {
	const start = `{"account_id":"7","peer":"channel:5","user":"user:12","revision":"review",`
	for _, suffix := range []string{`"hours":0,"deny":["photos"]}`, `"hours":null,"deny":["text"]}`, `"hours":24,"deny":[]}`, `"hours":24,"action":"ban","deny":["photos"]}`, `"hours":1,"hours":24,"deny":["text"]}`} {
		if _, _, ok := readRestriction(strings.NewReader(start + suffix)); ok {
			t.Fatal(suffix)
		}
	}
	d, deny, ok := readRestriction(strings.NewReader(start + `"hours":1,"deny":["photos"]}`))
	if !ok || d.hours != 1 || len(deny) != 1 || deny[0] != "photos" {
		t.Fatal("valid choice rejected")
	}
}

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
