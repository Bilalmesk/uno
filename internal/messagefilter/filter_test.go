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

func TestRegexAggregateBudgetFailsOpen(t *testing.T) {
	// Valid under the per-expression compile bound, but far too expensive
	// against a maximum-size nonmatch. Inverting it must not turn an
	// unperformed match into a hidden message.
	m := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{
		{ID: "expensive", Pattern: "[ab]{400}c", Mode: "regex", Enabled: true, Invert: true},
	}})
	row := ordinary("user:9", strings.Repeat("a", MaxTextBytes))
	if got := m.Evaluate(row); got != (Result{Limited: true}) {
		t.Fatalf("expensive inverted regex did not fail open: %+v", got)
	}
	if got := m.Evaluate(ordinary("user:9", "abc")); got.RuleID != "expensive" || !got.Hidden || got.Limited {
		t.Fatalf("short exact inverted expression changed: %+v", got)
	}
	// An unaffordable earlier scoped rule cannot be skipped to allow a
	// later shared literal to hide the row; that would change precedence.
	precedence := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{
		{ID: "scoped", Peer: "user:9", Pattern: "[ab]{400}c", Mode: "regex", Enabled: true},
		{ID: "shared", Pattern: "a", Enabled: true},
	}})
	if got := precedence.Evaluate(row); got != (Result{Limited: true}) {
		t.Fatalf("later shared rule bypassed exhausted scoped rule: %+v", got)
	}
	if got := precedence.Evaluate(ordinary("user:8", row.VisibleText)); got != (Result{Hidden: true, RuleID: "shared"}) {
		t.Fatalf("unrelated scoped rule affected another peer: %+v", got)
	}
	// Ineligible rows are still skipped rather than evaluated or limited.
	row.Incoming = false
	if got := m.Evaluate(row); got != (Result{}) {
		t.Fatalf("ineligible row consumed budget: %+v", got)
	}
}

func TestRegexBudgetSharedAcrossScopedAndSharedRules(t *testing.T) {
	rules := make([]Rule, MaxRules)
	for i := range rules {
		rules[i] = Rule{ID: fmt.Sprintf("rule-%d", i), Pattern: "[ab]+c", Mode: "regex", Enabled: true}
		if i < MaxRules/2 {
			rules[i].Peer = "user:9"
		}
	}
	// All earlier regexes are nonmatches on an a-only candidate. The last
	// inverted rule would hide if it is actually evaluated within budget.
	rules[len(rules)-1].Invert = true
	m := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: rules})
	cost := m.shared[0].regexCost
	allowedLength := MaxRegexWork/(MaxRules*cost) - 1
	if allowedLength <= 0 || allowedLength+1 > MaxTextBytes {
		t.Fatal("fixture did not reach the intended aggregate boundary")
	}
	within := ordinary("user:9", strings.Repeat("a", allowedLength))
	if got := m.Evaluate(within); got.RuleID != rules[len(rules)-1].ID || !got.Hidden || got.Limited {
		t.Fatalf("completed rules within budget: %+v", got)
	}
	over := ordinary("user:9", strings.Repeat("a", allowedLength+1))
	if got := m.Evaluate(over); got != (Result{Limited: true}) {
		t.Fatalf("scoped/shared budget was reset or skipped: %+v", got)
	}
	// Out-of-scope rules must not consume this candidate's work allowance.
	if got := m.Evaluate(ordinary("user:8", over.VisibleText)); got.RuleID != rules[len(rules)-1].ID || !got.Hidden || got.Limited {
		t.Fatalf("unrelated scoped rules consumed budget: %+v", got)
	}
	rules[0] = Rule{ID: "first", Peer: "user:9", Pattern: "a", Enabled: true}
	early := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: rules})
	if got := early.Evaluate(over); got != (Result{Hidden: true, RuleID: "first"}) {
		t.Fatalf("verified earlier literal precedence changed: %+v", got)
	}
}

func TestRegexBudgetExactChargeAndLiteralWork(t *testing.T) {
	m := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{
		{ID: "regex", Pattern: "^a+$", Mode: "regex", Enabled: true},
	}})
	rule := m.shared[0]
	text := "aaaaa"
	exact := rule.regexCost * (len(text) + 1)
	if got, stop := evaluateRules(m.shared, text, &exact); !stop || got != (Result{Hidden: true, RuleID: "regex"}) || exact != 0 {
		t.Fatalf("exact boundary did not evaluate the complete rule: %+v remaining=%d", got, exact)
	}
	short := rule.regexCost*(len(text)+1) - 1
	if got, stop := evaluateRules(m.shared, text, &short); !stop || got != (Result{Limited: true}) {
		t.Fatalf("insufficient deterministic budget did not fail open: %+v", got)
	}
	// Case-sensitive literal matching is unaffected by the RE2 allowance.
	literal := []compiledRule{{id: "literal", literal: "aaaa"}}
	none := 0
	if got, stop := evaluateRules(literal, text, &none); !stop || got != (Result{Hidden: true, RuleID: "literal"}) {
		t.Fatalf("literal was charged regex work: %+v", got)
	}
}

func BenchmarkRegexBudgetLoadedWindow(b *testing.B) {
	for _, tc := range []struct {
		name, pattern string
		count         int
		wantLimited   bool
	}{
		{"over-bound", "[ab]{400}c", MaxRules, true},
		{"within-bound", "[ab]{12}c", 1, false},
	} {
		b.Run(tc.name, func(b *testing.B) {
			rules := make([]Rule, tc.count)
			for i := range rules {
				rules[i] = Rule{ID: fmt.Sprintf("rule-%d", i), Pattern: tc.pattern, Mode: "regex", Enabled: true}
			}
			m, err := Compile(Policy{Enabled: true, SharedInChats: true, Rules: rules})
			if err != nil {
				b.Fatal(err)
			}
			length := MaxTextBytes
			if !tc.wantLimited {
				length = min(length, MaxRegexWork/m.shared[0].regexCost-1)
			}
			row := ordinary("user:9", strings.Repeat("a", length))
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				for j := 0; j < 250; j++ {
					if got := m.Evaluate(row); got.Hidden || got.Limited != tc.wantLimited {
						b.Fatalf("unexpected bounded result: %+v", got)
					}
				}
			}
		})
	}
}

func TestProjectionLimitRequiresApplicableRule(t *testing.T) {
	r := Rule{ID: "one", Pattern: "a", Enabled: true, Invert: true}
	scoped := r
	scoped.Peer = "user:8"
	disabled := r
	disabled.Enabled = false
	for _, tc := range []struct {
		name      string
		policy    Policy
		broadcast bool
		limited   bool
	}{
		{"empty enabled policy", Policy{Enabled: true}, false, false},
		{"disabled policy", Policy{SharedInChats: true, Rules: []Rule{r}}, false, false},
		{"disabled rule", Policy{Enabled: true, SharedInChats: true, Rules: []Rule{disabled}}, false, false},
		{"different peer", Policy{Enabled: true, Rules: []Rule{scoped}}, false, false},
		{"broadcast only direct", Policy{Enabled: true, Rules: []Rule{r}}, false, false},
		{"broadcast applicable", Policy{Enabled: true, Rules: []Rule{r}}, true, true},
		{"shared opt-in applicable", Policy{Enabled: true, SharedInChats: true, Rules: []Rule{r}}, false, true},
		{"exact peer applicable", Policy{Enabled: true, Rules: []Rule{{ID: "one", Peer: "user:9", Pattern: "a", Enabled: true}}}, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := mustCompile(t, tc.policy)
			for _, row := range []Candidate{
				{Peer: "user:9", Ordinary: true, Incoming: true},
				ordinary("user:9", strings.Repeat("x", MaxTextBytes+1)),
				ordinary("user:9", string([]byte{0xff})),
			} {
				if tc.broadcast {
					row.Peer = "channel:9"
					row.Broadcast = true
				}
				if got := m.Evaluate(row); got != (Result{Limited: tc.limited}) {
					t.Errorf("projection limit did not respect applicability: %+v", got)
				}
			}
		})
	}
}

func TestIgnoreCaseLiteralUsesQuotedRE2Budget(t *testing.T) {
	r := Rule{ID: "fold", Pattern: "K.*", Enabled: true, IgnoreCase: true}
	m := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{r}})
	// Kelvin sign is in the same Unicode simple-fold class as K. The dot
	// and star must remain literal characters, not regex operators.
	if got := m.Evaluate(ordinary("user:9", "K.*")); got != (Result{Hidden: true, RuleID: "fold"}) {
		t.Fatalf("simple fold or quoted metacharacters changed: %+v", got)
	}
	if got := m.Evaluate(ordinary("user:9", "kanything")); got != (Result{}) {
		t.Fatalf("case-insensitive literal treated as expression: %+v", got)
	}
	r.Invert = true
	inverted := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{r}})
	if got := inverted.Evaluate(ordinary("user:9", "K.*")); got != (Result{}) {
		t.Fatalf("inverted simple fold changed: %+v", got)
	}
	if got := inverted.Evaluate(ordinary("user:9", "kanything")); got != (Result{Hidden: true, RuleID: "fold"}) {
		t.Fatalf("inverted nonmatch changed: %+v", got)
	}
	r.Pattern = strings.Repeat("K", MaxPatternBytes)
	long := mustCompile(t, Policy{Enabled: true, SharedInChats: true, Rules: []Rule{r}})
	if got := long.Evaluate(ordinary("user:9", strings.Repeat("x", MaxTextBytes))); got != (Result{Limited: true}) {
		t.Fatalf("unperformed inverted folded literal hid a row: %+v", got)
	}
}
