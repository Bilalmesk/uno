// Package logscan holds one rule about the core's log and checks every line
// against it: no user content in the log.
//
// What is not user content: a level, a code, a count, a duration, a peer
// identifier, a media type and our own fixed text. What is: a message body, a
// caption, a file name, a peer title, a URL, a query - and a raw error, unless
// the site says why not, because an error is the one value that can echo a
// parameter straight back.
//
// The log leaves the machine whenever someone ticks the private-log box, and
// the core sees message bodies, captions, file names, peer titles, URLs and
// search queries all day. A line that prints one of those turns a support paste
// into a copy of somebody's conversation. What a support log actually needs is
// the state and the shape of the failure: which step, how many, how long, which
// code.
//
// This is a test rather than a review rule because the review is the thing that
// was missed: four separate lines were carrying content and each looked
// reasonable on its own.
//
// It covers the Go side only. The page keeps its own console log, which is a
// separate surface with its own rules and has not been looked at.
package logscan

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// contentFields are the identifiers that carry what a person sent or typed, in
// this codebase's own naming. An argument that mentions one of these can put
// user content in the log, so it is refused by name.
//
// The list is deliberately about names the code already uses for content, not
// about every possible expression: a rule that has to guess is a rule that
// either passes everything or fails on the day someone renames a variable. When
// a new field carries content, it is added here, and the next line that prints
// it is red before it can ship.
var contentFields = []string{
	"Text", "Body", "Caption", "Name", "Title", "Query", "Username",
	"FirstName", "LastName", "Link", "URL", "Path", "Filename", "FileName",
	"Preview", "Message", "Msg", "Content", "Subject", "Address",
}

// contentIdents are the short local names the same content travels under.
var contentIdents = []string{"q", "query", "text", "body", "caption", "name", "title", "link", "url"}

// allowedExprs are arguments a line may pass to %s, %q or %v because they name
// a state, a code, a count or an error rather than content. Each one is here
// because it was looked at: a value type from Telegram's own error, a fixed
// string the core chose, a duration, a count.
var allowedExprs = map[string]bool{
	// A value Telegram itself named: the refusal's type and its numeric code.
	// The raw error is not here: an error can echo a parameter back, which is
	// the whole reason this rule exists. A site that needs one says why, with a
	// logscan:allow comment on its own line.
	"e.Type": true, "e.Code": true,
	// The core's own words for a state it chose. "what" is the step name the
	// diag.LogError helper is called with, and every call passes a literal.
	"level": true, "kind": true, "code": true, "detail": true, "what": true,
	"outcome": true, "reason": true, "reasons": true, "outcomeText": true,
	// An identifier, not content: a peer key is "user:123", a route is the
	// name of an interface method, and a panic value is the core's own bug.
	"key": true, "peer": true, "peerKey": true, "route": true, "r": true,
	"methodOf()": true, "entityTypesOf()": true,
	// A duration or a media type, which are numbers and names of formats.
	"time.Since()": true, "time.Since().Round()": true, "info.Mime": true,
	// gotd's own message text: a fixed literal in its source. Its values
	// travel in attributes, which the logger drops.
	"msg": true,
	// The build's playback probe reporting what it did - our own status, with a
	// seek position in it, from runPlaybackProbe, reachable only with
	// UNO_MEDIA_PROBE=1. The launch check reads this line, so its length alone is
	// not enough. If it ever carries a file name or a peer's text it stops being
	// an exception, and the entry comes out.
	"body.Result": true,
}

// safeVerbs print a number, a boolean or a type. Nothing a person typed
// survives them.
var safeVerbs = map[rune]bool{'d': true, 't': true, 'T': true, 'x': true, 'X': true, 'o': true, 'b': true, 'v': false, 's': false, 'q': false}

// RULE is the sentence the failure prints, so the next person reads the rule
// rather than guessing at it.
const RULE = "no user content in the log: a level, a code, a count, a duration, " +
	"a peer identifier, a media type and our own fixed text are not content; a raw error is, unless the site says why not"

// allowMark introduces a per-site exception on the line of the log call itself:
//
//	log.Printf("...: %v", err) // logscan:allow <why this cannot carry content>
//
// The exception is deliberately narrow. It cannot excuse a content-bearing name
// - that check runs first and a marker never reaches it - and it has to say why,
// in a sentence, next to the line it excuses. maxAllowMarks keeps the list short
// enough to read in one go: a rule with a dozen exceptions is not a rule.
const allowMark = "logscan:allow "

// maxAllowMarks is the number of sites allowed to print something the rule
// refuses by default. Two today: the playback server's own listener failure and
// the app's own cache read. The number is here so a third has to be argued for
// rather than added quietly.
const maxAllowMarks = 3

// allowedList is what a line may print instead, in the failure message rather
// than only in this file: a rule that has to be looked up is a rule that gets
// worked around.
func allowedList() string {
	names := make([]string, 0, len(allowedExprs))
	for name := range allowedExprs {
		names = append(names, name)
	}
	sort.Strings(names)
	return "a number, a boolean or a type, a literal, or one of " + strings.Join(names, ", ")
}

func TestNoUserContentInTheLog(t *testing.T) {
	root := filepath.Join("..")
	var files []string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files = append(files, path)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(files)
	var problems []string
	for _, file := range files {
		problems = append(problems, scanFile(t, file)...)
	}
	if len(problems) > 0 {
		t.Fatalf("%s\n\nA line may print: %s.\n\n%s", RULE, allowedList(), strings.Join(problems, "\n  "))
	}
}

func scanFile(t *testing.T, file string) []string {
	src, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	parsed, err := parser.ParseFile(fset, file, src, parser.ParseComments)
	if err != nil {
		t.Fatalf("%s: %v", file, err)
	}
	marks := allowMarks(fset, parsed)
	debugged := debugRanges(fset, parsed)
	var problems []string
	ast.Inspect(parsed, func(node ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		pkg, ok := sel.X.(*ast.Ident)
		if !ok || pkg.Name != "log" {
			return true
		}
		switch sel.Sel.Name {
		case "Printf", "Print", "Println":
		default:
			return true
		}
		where := fset.Position(call.Pos())
		args := call.Args
		if sel.Sel.Name != "Printf" {
			for _, arg := range args {
				if name, bad := contentIn(arg); bad {
					problems = append(problems, location(where, file)+": prints "+name+" without a format that limits it")
				}
			}
			return true
		}
		if len(args) == 0 {
			return true
		}
		format, ok := args[0].(*ast.BasicLit)
		if !ok || format.Kind != token.STRING {
			problems = append(problems, location(where, file)+": the format string is not a literal, so no one can read what it prints")
			return true
		}
		verbs, err := verbsOf(format.Value)
		if err != nil {
			problems = append(problems, location(where, file)+": "+err.Error())
			return true
		}
		for index, verb := range verbs {
			argIndex := index + 1
			if argIndex >= len(args) {
				break
			}
			arg := args[argIndex]
			if safeVerbs[verb] {
				continue
			}
			if isConstant(arg) {
				continue
			}
			expr := exprText(arg)
			if allowedExprs[expr] {
				continue
			}
			// A content-bearing name is refused whatever the line says about
			// itself: an exception can excuse an error, never a message.
			if name, bad := contentIn(arg); bad {
				problems = append(problems, location(where, file)+": prints "+name+" through %"+string(verb))
				continue
			}
			// Debug is the one place a raw value may be written: somebody
			// chose to read everything, and the line still may not print a
			// message body, which is refused above this.
			if debugged.contains(where.Line) || marks.excuses(call) {
				continue
			}
			problems = append(problems, location(where, file)+": prints "+expr+" through %"+string(verb)+", which can carry content and is not in the allowed set")
		}
		return true
	})
	return problems
}

// marks maps the lines that carry a logscan:allow comment to the sentence that
// excuses them, with the file set needed to place a call on those lines.
type marks struct {
	fset  *token.FileSet
	lines map[int]string
}

func allowMarks(fset *token.FileSet, parsed *ast.File) marks {
	found := marks{fset: fset, lines: map[int]string{}}
	for _, group := range parsed.Comments {
		for _, comment := range group.List {
			body, ok := strings.CutPrefix(comment.Text, "//")
			if !ok {
				continue
			}
			text, ok := strings.CutPrefix(strings.TrimSpace(body), allowMark)
			if !ok {
				continue
			}
			found.lines[fset.Position(comment.Pos()).Line] = strings.TrimSpace(text)
		}
	}
	return found
}

// excuses reports whether the call carries an exception on its own line. A
// marker anywhere else is not an exception: it sits on the line it excuses, so
// a reader cannot miss it and a moved line loses it.
func (m marks) excuses(call *ast.CallExpr) bool {
	line := m.fset.Position(call.Pos()).Line
	_, ok := m.lines[line]
	return ok
}

// debugRanges are the line spans inside an `if diag.Enabled(diag.LevelDebug)`
// block (or diag's own `if Enabled(LevelDebug)`). A log line there is written
// only for somebody who asked for everything, which is where a raw value
// belongs when a site really needs one.
type span struct{ from, to int }

type debugSpans []span

func debugRanges(fset *token.FileSet, parsed *ast.File) debugSpans {
	var spans debugSpans
	ast.Inspect(parsed, func(node ast.Node) bool {
		stmt, ok := node.(*ast.IfStmt)
		if !ok || !isDebugCondition(stmt.Cond) {
			return true
		}
		spans = append(spans, span{
			from: fset.Position(stmt.Body.Lbrace).Line,
			to:   fset.Position(stmt.Body.Rbrace).Line,
		})
		return true
	})
	return spans
}

func (r debugSpans) contains(line int) bool {
	for _, span := range r {
		if line >= span.from && line <= span.to {
			return true
		}
	}
	return false
}

// isDebugCondition recognises diag.Enabled(diag.LevelDebug) and diag's own
// Enabled(LevelDebug), which is the same gate written from inside the package.
func isDebugCondition(cond ast.Expr) bool {
	call, ok := cond.(*ast.CallExpr)
	if !ok {
		return false
	}
	name := exprText(call.Fun)
	if name != "diag.Enabled" && name != "Enabled" {
		return false
	}
	if len(call.Args) != 1 {
		return false
	}
	arg := exprText(call.Args[0])
	return arg == "diag.LevelDebug" || arg == "LevelDebug"
}

// list is every exception in the tree, for the guard below.
func (m marks) list() []string {
	out := make([]string, 0, len(m.lines))
	for _, reason := range m.lines {
		out = append(out, reason)
	}
	sort.Strings(out)
	return out
}

func location(pos token.Position, file string) string {
	return filepath.Base(filepath.Dir(file)) + "/" + filepath.Base(file) + ":" + strconv.Itoa(pos.Line)
}

// verbsOf returns the verbs in order, with width and precision removed.
func verbsOf(quoted string) ([]rune, error) {
	format, err := strconv.Unquote(quoted)
	if err != nil {
		return nil, err
	}
	var verbs []rune
	for i := 0; i < len(format); i++ {
		if format[i] != '%' {
			continue
		}
		i++
		for i < len(format) && strings.ContainsRune("+-# 0123456789.*", rune(format[i])) {
			i++
		}
		if i < len(format) {
			verbs = append(verbs, rune(format[i]))
		}
	}
	return verbs, nil
}

func isConstant(arg ast.Expr) bool {
	_, ok := arg.(*ast.BasicLit)
	return ok
}

func exprText(arg ast.Expr) string {
	switch v := arg.(type) {
	case *ast.Ident:
		return v.Name
	case *ast.SelectorExpr:
		return exprText(v.X) + "." + v.Sel.Name
	case *ast.CallExpr:
		return exprText(v.Fun) + "()"
	}
	return ""
}

// contentIn reports the content-bearing name an expression mentions, if any.
func contentIn(arg ast.Expr) (string, bool) {
	found := ""
	ast.Inspect(arg, func(node ast.Node) bool {
		if found != "" {
			return false
		}
		switch v := node.(type) {
		case *ast.Ident:
			for _, name := range contentIdents {
				if v.Name == name {
					found = v.Name
					return false
				}
			}
			for _, name := range contentFields {
				if v.Name == name {
					found = v.Name
					return false
				}
			}
		case *ast.SelectorExpr:
			for _, name := range contentFields {
				if v.Sel.Name == name {
					found = v.Sel.Name
					return false
				}
			}
		}
		return true
	})
	return found, found != ""
}

// TestExceptionsAreFewAndSayWhy keeps the escape hatch from becoming the rule.
// An exception has to sit on a log call, has to be a sentence, and the whole
// tree may hold only a handful - the same shape as the audit's one-entry guard.
func TestExceptionsAreFewAndSayWhy(t *testing.T) {
	root := filepath.Join("..")
	var files []string
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files = append(files, path)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(files)
	var all []string
	for _, file := range files {
		src, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		fset := token.NewFileSet()
		parsed, err := parser.ParseFile(fset, file, src, parser.ParseComments)
		if err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		found := allowMarks(fset, parsed)
		if len(found.lines) == 0 {
			continue
		}
		// Every exception must be attached to a log call on its own line, or it
		// is a leftover that excuses nothing and will hide a future line.
		calls := map[int]bool{}
		ast.Inspect(parsed, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
				if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "log" {
					calls[fset.Position(call.Pos()).Line] = true
				}
			}
			return true
		})
		for line, reason := range found.lines {
			where := filepath.Base(filepath.Dir(file)) + "/" + filepath.Base(file) + ":" + strconv.Itoa(line)
			if !calls[line] {
				t.Errorf("%s: the exception is not on a log line", where)
			}
			if len(reason) < 20 {
				t.Errorf("%s: the exception says %q, which is not a reason", where, reason)
			}
			all = append(all, where+": "+reason)
		}
	}
	if len(all) > maxAllowMarks {
		t.Fatalf("%d exceptions, at most %d: %s", len(all), maxAllowMarks, strings.Join(all, "\n  "))
	}
}
