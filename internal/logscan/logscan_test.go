// Package logscan holds one rule about the core's log and checks every line
// against it: no user content in the log, lengths and types only.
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
	"err": true, "e.Type": true, "e.Code": true,
	// The core's own words for a state it chose.
	"level": true, "kind": true, "code": true, "detail": true,
	"outcome": true, "reason": true, "reasons": true, "outcomeText": true,
	// An identifier, not content: a peer key is "user:123", a route is the
	// name of an interface method, and a panic value is the core's own bug.
	"key": true, "peer": true, "peerKey": true, "route": true, "r": true, "peerErr": true,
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
const RULE = "no user content in the log, lengths and types only"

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
	parsed, err := parser.ParseFile(fset, file, src, 0)
	if err != nil {
		t.Fatalf("%s: %v", file, err)
	}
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
			if name, bad := contentIn(arg); bad {
				problems = append(problems, location(where, file)+": prints "+name+" through %"+string(verb))
				continue
			}
			problems = append(problems, location(where, file)+": prints "+expr+" through %"+string(verb)+", which can carry content and is not in the allowed set")
		}
		return true
	})
	return problems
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
