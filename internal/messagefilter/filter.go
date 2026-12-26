// Package messagefilter evaluates optional local display filters. It has no
// store, Telegram client, receipt, export, or network side effects. The caller
// owns profile lifetime and must give it only already-visible ordinary text.
package messagefilter

import (
	"errors"
	"fmt"
	"regexp"
	"regexp/syntax"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	MaxRules        = 32
	MaxPatternBytes = 256
	MaxTextBytes    = 16 * 1024
	// MaxRegexWork bounds the aggregate estimated RE2 work for one visible
	// candidate, including case-insensitive literals compiled as quoted RE2,
	// across applicable scoped and shared rules. It is a stable
	// work-unit budget, not elapsed time or an instruction counter.
	MaxRegexWork = 256 * 1024
	maxIDBytes   = 64
	maxProgram   = 2048
)

type Rule struct {
	ID         string `json:"id"`
	Peer       string `json:"peer,omitempty"` // Empty means shared; exact canonical peer otherwise.
	Pattern    string `json:"pattern"`
	Mode       string `json:"mode,omitempty"` // Empty or literal is the default; regex is opt-in.
	Enabled    bool   `json:"enabled"`
	IgnoreCase bool   `json:"ignore_case"`
	Invert     bool   `json:"invert"`
}

type Policy struct {
	Enabled       bool   `json:"enabled"`
	SharedInChats bool   `json:"shared_in_chats"` // Shared rules otherwise apply to confirmed broadcasts only.
	Rules         []Rule `json:"rules"`
}

// Candidate is a projected, explicitly eligible row. The caller must not
// supply a raw caption with concealed text, callback data or an unconfirmed
// media body. VisibleComplete is false if the safe visible projection is
// incomplete; such a row stays visible rather than being incorrectly hidden.
type Candidate struct {
	Peer            string
	VisibleText     string
	Broadcast       bool
	Ordinary        bool
	Incoming        bool
	VisibleComplete bool
	Deleted         bool
	Expiring        bool
}

type Result struct {
	Hidden bool
	RuleID string
	// Limited means the candidate exceeded the bounded text or aggregate
	// regex work budget, or could not be projected completely. The caller
	// may show a truthful local hint.
	Limited bool
}

type compiledRule struct {
	id        string
	literal   string
	re        *regexp.Regexp
	regexCost int
	invert    bool
}

// Matcher holds only one profile's compiled rules. It is immutable after
// Compile and safe for concurrent reads; never reuse it across profile swaps.
type Matcher struct {
	enabled       bool
	sharedInChats bool
	shared        []compiledRule
	scoped        map[string][]compiledRule
}

// Compile validates the entire policy before publishing any rules. Errors
// identify the row and error class but never echo its text or chat identity.
func Compile(policy Policy) (*Matcher, error) {
	if len(policy.Rules) > MaxRules {
		return nil, errors.New("too many message filters")
	}
	m := &Matcher{
		enabled:       policy.Enabled,
		sharedInChats: policy.SharedInChats,
		scoped:        make(map[string][]compiledRule),
	}
	seen := make(map[string]bool, len(policy.Rules))
	for i, r := range policy.Rules {
		fail := func(reason string) (*Matcher, error) {
			return nil, fmt.Errorf("filter %d: %s", i+1, reason)
		}
		if !validID(r.ID) || seen[r.ID] {
			return fail("invalid or duplicate id")
		}
		seen[r.ID] = true
		if r.Peer != "" && !validPeer(r.Peer) {
			return fail("invalid peer scope")
		}
		if !utf8.ValidString(r.Pattern) || len(r.Pattern) > MaxPatternBytes || strings.TrimSpace(r.Pattern) == "" {
			return fail("invalid or oversized pattern")
		}
		if r.Mode != "" && r.Mode != "literal" && r.Mode != "regex" {
			return fail("unknown pattern mode")
		}
		item := compiledRule{id: r.ID, invert: r.Invert}
		if r.Mode != "regex" && !r.IgnoreCase {
			item.literal = r.Pattern
		} else {
			pattern := r.Pattern
			if r.Mode != "regex" {
				pattern = regexp.QuoteMeta(pattern)
			}
			if r.IgnoreCase {
				pattern = "(?i:" + pattern + ")"
			}
			ast, err := syntax.Parse(pattern, syntax.Perl)
			if err != nil {
				return fail("invalid or unsupported expression")
			}
			// Bound the expansion of nested counted repetitions before
			// regexp.Compile simplifies the syntax tree. Matching itself is
			// Go's linear-time regexp engine, not a backtracking engine.
			cost := expressionCost(ast)
			if cost > maxProgram {
				return fail("expression is too complex")
			}
			// The expanded syntax estimate includes rune/class sizes, while
			// the compiled program includes control instructions. Charge the
			// larger measure so a short expression cannot imply cheap work.
			prog, err := syntax.Compile(ast.Simplify())
			if err != nil {
				return fail("invalid or unsupported expression")
			}
			item.regexCost = max(cost, len(prog.Inst))
			item.re, err = regexp.Compile(pattern)
			if err != nil {
				return fail("invalid or unsupported expression")
			}
			if item.re.MatchString("") {
				return fail("expression matches empty text")
			}
		}
		if !r.Enabled {
			continue
		}
		if r.Peer == "" {
			m.shared = append(m.shared, item)
		} else {
			m.scoped[r.Peer] = append(m.scoped[r.Peer], item)
		}
	}
	return m, nil
}

func validID(s string) bool {
	if len(s) == 0 || len(s) > maxIDBytes {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func validPeer(s string) bool {
	kind, id, found := strings.Cut(s, ":")
	if !found || (kind != "user" && kind != "chat" && kind != "channel") {
		return false
	}
	n, err := strconv.ParseInt(id, 10, 64)
	return err == nil && n > 0 && strconv.FormatInt(n, 10) == id
}

// expressionCost conservatively counts expanded syntax nodes with saturation.
// The parser has already bounded recursion by the short input length.
func expressionCost(r *syntax.Regexp) int {
	if r == nil {
		return 0
	}
	cost := 1
	if r.Op == syntax.OpLiteral || r.Op == syntax.OpCharClass {
		cost += len(r.Rune)
	}
	for _, child := range r.Sub {
		cost += expressionCost(child)
		if cost > maxProgram {
			return maxProgram + 1
		}
	}
	if r.Op == syntax.OpRepeat {
		repeats := r.Max
		if repeats < 0 {
			repeats = r.Min + 1
		}
		if repeats > 0 {
			if cost > maxProgram/repeats {
				return maxProgram + 1
			}
			cost *= repeats
		}
	}
	return cost
}

func (r compiledRule) matches(text string) bool {
	var found bool
	if r.re != nil {
		found = r.re.MatchString(text)
	} else {
		found = strings.Contains(text, r.literal)
	}
	return found != r.invert
}

// Evaluate reports a local display decision only. It never edits the
// candidate, its raw text, a read marker or the profile. Per-dialog rules take
// precedence over shared rules. The UI must render an explicit reveal control;
// deciding to display a filtered row does not require another evaluation.
func (m *Matcher) Evaluate(c Candidate) Result {
	if m == nil || !m.enabled || !c.Ordinary || !c.Incoming || c.Deleted || c.Expiring || !validPeer(c.Peer) {
		return Result{}
	}
	scoped := m.scoped[c.Peer]
	var shared []compiledRule
	if c.Broadcast || m.sharedInChats {
		shared = m.shared
	}
	// No applicable enabled rule means no evaluation was required, even
	// when the visible projection is incomplete or exceeds the text bound.
	if len(scoped) == 0 && len(shared) == 0 {
		return Result{}
	}
	if !c.VisibleComplete || len(c.VisibleText) > MaxTextBytes || !utf8.ValidString(c.VisibleText) {
		return Result{Limited: true}
	}
	if strings.TrimSpace(c.VisibleText) == "" {
		return Result{}
	}
	remaining := MaxRegexWork
	if result, stop := evaluateRules(scoped, c.VisibleText, &remaining); stop {
		return result
	}
	if result, stop := evaluateRules(shared, c.VisibleText, &remaining); stop {
		return result
	}
	return Result{}
}

// A rule is either fully evaluated or not evaluated at all. Do not truncate
// text or guess the outcome of an inverted expression. A proven earlier
// match retains ordinary precedence; otherwise exhaustion leaves the row
// visible with a Limited result. UTF-8 bytes conservatively bound runes.
func evaluateRules(rules []compiledRule, text string, remaining *int) (Result, bool) {
	units := len(text) + 1
	for _, r := range rules {
		if r.re != nil {
			if r.regexCost > *remaining/units {
				return Result{Limited: true}, true
			}
			*remaining -= r.regexCost * units
		}
		if r.matches(text) {
			return Result{Hidden: true, RuleID: r.id}, true
		}
	}
	return Result{}, false
}
