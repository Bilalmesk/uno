package messagefilter

import (
	"fmt"
	"strings"
	"sync"
	"testing"
)

func ordinary(peer, text string) Candidate {
	return Candidate{Peer: peer, VisibleText: text, Ordinary: true, Incoming: true, VisibleComplete: true}
}

func mustCompile(t *testing.T, p Policy) *Matcher {
	t.Helper()
	m, err := Compile(p)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestScopedAndSharedFilters(t *testing.T) {
	p := Policy{Enabled: true, Rules: []Rule{
		{ID: "local", Peer: "user:9", Pattern: "SALE", Enabled: true, IgnoreCase: true},
		{ID: "shared", Pattern: "spam", Enabled: true},
		{ID: "invert", Peer: "chat:4", Pattern: "^approved", Mode: "regex", Enabled: true, Invert: true},
		{ID: "disabled", Peer: "user:9", Pattern: "other", Enabled: false},
		{ID: "arabic", Peer: "channel:5", Pattern: "إعلان", Enabled: true},
	}}
	m := mustCompile(t, p)
	for _, tc := range []struct {
		name string
		row  Candidate
		want string
	}{
		{"exact local unicode case", ordinary("user:9", "sale today"), "local"},
		{"other peer", ordinary("user:8", "sale today"), ""},
		{"similar ID", ordinary("user:90", "sale today"), ""},
		{"disabled", ordinary("user:9", "other"), ""},
		{"group not broadcast", ordinary("channel:3", "spam"), ""},
		{"shared broadcast", Candidate{Peer: "channel:3", VisibleText: "spam", Broadcast: true, Ordinary: true, Incoming: true, VisibleComplete: true}, "shared"},
		{"inverted match stays", ordinary("chat:4", "approved notice"), ""},
		{"inverted nonmatch hidden", ordinary("chat:4", "other notice"), "invert"},
		{"Arabic", ordinary("channel:5", "هذا إعلان"), "arabic"},
		{"invalid peer", ordinary("channel:03", "spam"), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := m.Evaluate(tc.row)
			if got.Hidden != (tc.want != "") || got.RuleID != tc.want || got.Limited {
				t.Fatalf("got %+v want rule %q", got, tc.want)
			}
		})
	}
	p.SharedInChats = true
	both := mustCompile(t, p)
	if got := both.Evaluate(ordinary("user:9", "sale and spam")); got.RuleID != "local" {
		t.Fatalf("dialog priority: %+v", got)
	}
	if got := both.Evaluate(ordinary("user:8", "spam")); !got.Hidden || got.RuleID != "shared" {
		t.Fatalf("opt-in shared in chats: %+v", got)
	}
	otherProfile := mustCompile(t, Policy{Enabled: true})
	if got := otherProfile.Evaluate(ordinary("user:9", "sale and spam")); got.Hidden {
		t.Fatal("rules crossed matchers")
	}
	p.Enabled = false
	if got := mustCompile(t, p).Evaluate(ordinary("user:9", "sale")); got.Hidden {
		t.Fatal("disabled policy applied")
	}
	t.Log("FILTER_SCOPE exact-dialog shared broadcast opt-in and isolation passed")
}

func TestFiltersLeaveIneligibleAndIncompleteRowsVisible(t *testing.T) {
	m := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{
		{ID: "invert", Pattern: "approved", Enabled: true, Invert: true},
	}})
	base := ordinary("user:9", "DUMMY")
	if !m.Evaluate(base).Hidden {
		t.Fatal("positive invert did not match")
	}
	for _, tc := range []struct {
		name    string
		change  func(*Candidate)
		limited bool
	}{
		{"outgoing", func(c *Candidate) { c.Incoming = false }, false},
		{"service", func(c *Candidate) { c.Ordinary = false }, false},
		{"deleted", func(c *Candidate) { c.Deleted = true }, false},
		{"expiring", func(c *Candidate) { c.Expiring = true }, false},
		{"hidden or incomplete", func(c *Candidate) { c.VisibleComplete = false }, true},
		{"oversized", func(c *Candidate) { c.VisibleText = strings.Repeat("x", MaxTextBytes+1) }, true},
		{"invalid utf8", func(c *Candidate) { c.VisibleText = string([]byte{0xff}) }, true},
		{"blank", func(c *Candidate) { c.VisibleText = "  " }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := base
			tc.change(&c)
			got := m.Evaluate(c)
			if got.Hidden || got.RuleID != "" || got.Limited != tc.limited {
				t.Fatalf("ordinary filter hid incomplete/ineligible row: %+v", got)
			}
		})
	}
	t.Log("FILTER_VISIBILITY ineligible and incomplete rows stay visible")
}

func TestFilterValidationAndBoundedRegex(t *testing.T) {
	valid := Rule{ID: "rule-1", Pattern: "DUMMY_SECRET", Enabled: true}
	for _, tc := range []struct {
		name string
		edit func(*Rule)
	}{
		{"bad ID", func(r *Rule) { r.ID = "invalid id" }},
		{"bad peer", func(r *Rule) { r.Peer = "user:+9" }},
		{"zero peer", func(r *Rule) { r.Peer = "user:0" }},
		{"overflow peer", func(r *Rule) { r.Peer = "user:9223372036854775808" }},
		{"bad mode", func(r *Rule) { r.Mode = "wild" }},
		{"empty", func(r *Rule) { r.Pattern = " " }},
		{"oversized", func(r *Rule) { r.Pattern = strings.Repeat("x", MaxPatternBytes+1) }},
		{"invalid utf8", func(r *Rule) { r.Pattern = string([]byte{0xff}) }},
		{"unsupported lookahead", func(r *Rule) { r.Pattern = "DUMMY_SECRET(?=a)"; r.Mode = "regex" }},
		{"empty matching", func(r *Rule) { r.Pattern = ".*"; r.Mode = "regex" }},
		{"nested expansion", func(r *Rule) { r.Pattern = "DUMMY_SECRET(a{100}){100}"; r.Mode = "regex" }},
		{"program budget", func(r *Rule) { r.Pattern = "([A-Za-z0-9]{60}){10}"; r.Mode = "regex" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := valid
			tc.edit(&r)
			m, err := Compile(Policy{Enabled: true, Rules: []Rule{r}})
			if err == nil || m != nil || strings.Contains(err.Error(), "DUMMY_SECRET") {
				t.Fatalf("invalid rule accepted or echoed sensitive text: matcher=%t err=%v", m != nil, err)
			}
		})
	}
	if _, err := Compile(Policy{Rules: []Rule{valid, valid}}); err == nil {
		t.Fatal("duplicate id accepted")
	}
	if _, err := Compile(Policy{Rules: make([]Rule, MaxRules+1)}); err == nil {
		t.Fatal("oversized rule set accepted")
	}
	literal := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{
		{ID: "literal", Pattern: "a.*b", Enabled: true},
		{ID: "regex", Pattern: "^x(a+)+y$", Mode: "regex", Enabled: true},
	}})
	if got := literal.Evaluate(ordinary("user:9", "a123b")); got.Hidden {
		t.Fatalf("literal treated as regex: %+v", got)
	}
	if got := literal.Evaluate(ordinary("user:9", "a.*b")); got.RuleID != "literal" {
		t.Fatalf("literal no match: %+v", got)
	}
	if got := literal.Evaluate(ordinary("user:9", "x"+strings.Repeat("a", MaxTextBytes-2)+"z")); got.Hidden || got.Limited {
		t.Fatalf("bounded regex nonmatch: %+v", got)
	}
	if got := literal.Evaluate(ordinary("user:9", "xaaay")); got.RuleID != "regex" {
		t.Fatalf("regex no match: %+v", got)
	}
	t.Log("FILTER_VALIDATION malformed, private error, complexity and literal mode passed")
}

func TestMatcherConcurrentProfileReads(t *testing.T) {
	m := mustCompile(t, Policy{Enabled: true, Rules: []Rule{{ID: "one", Peer: "user:9", Pattern: "hello", Enabled: true, IgnoreCase: true}}})
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 100; j++ {
				if got := m.Evaluate(ordinary("user:9", "HELLO")); !got.Hidden || got.RuleID != "one" {
					t.Errorf("concurrent decision: %+v", got)
				}
			}
		}()
	}
	wg.Wait()
}

func BenchmarkFilterLoadedWindow(b *testing.B) {
	rules := make([]Rule, MaxRules)
	for i := range rules {
		rules[i] = Rule{ID: fmt.Sprintf("rule-%d", i), Pattern: fmt.Sprintf("DUMMY-%d", i), Enabled: true}
	}
	m, err := Compile(Policy{Enabled: true, SharedInChats: true, Rules: rules})
	if err != nil {
		b.Fatal(err)
	}
	row := ordinary("user:9", strings.Repeat("ordinary message caption ", 15))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		for j := 0; j < 250; j++ {
			if m.Evaluate(row).Hidden {
				b.Fatal("unexpected match")
			}
		}
	}
}
