package server

import (
	"strings"
	"testing"
)

func TestAdminSubmissionRequiresExplicitActionAndTitle(t *testing.T) {
	const head = `{"account_id":"7","peer":"channel:5","user":"user:12","revision":"test",`
	for _, tc := range []struct {
		tail string
		ok   bool
	}{
		{`"action":"save","rank":"Mod","rights":["ban_users"]}`, true},
		{`"action":"dismiss","rank":"","rights":[]}`, true},
		{`"action":"dismiss","rank":"Mod","rights":[]}`, false},
		{`"action":"save","rank":"","rights":[]}`, false},
		{`"action":"dismiss","rank":"","rights":null}`, false},
		{`"action":"save","rights":["ban_users"]}`, false},
		{`"action":"save","rank":null,"rights":["invite_users"]}`, false},
		{`"action":"save","action":"dismiss","rank":"","rights":[]}`, false},
		{`"action":"dismiss","rank":"","rights":[],"user":"user:13"}`, false},
	} {
		if _, ok := readAdminSubmission(strings.NewReader(head + tc.tail)); ok != tc.ok {
			t.Fatal(tc.tail)
		}
	}
}
