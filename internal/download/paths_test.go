package download

import (
	"path/filepath"
	"testing"
)

// Two different files with the same caption and the same quality must not land
// on one path: they are two queue rows and would be two writers.
func TestTwoMediaWithTheSameNameGetDifferentPaths(t *testing.T) {
	dir := "/downloads"
	a := Path(dir, "chat:9|101", 555, "الحلقة 1", "1080p")
	b := Path(dir, "chat:9|102", 556, "الحلقة 1", "1080p")
	if a == b {
		t.Fatalf("two different media share the path %q", a)
	}
	if filepath.Base(a) != filepath.Base(b) {
		t.Fatalf("the display names differ (%q vs %q), which they should not", a, b)
	}
	if filepath.Dir(a) == filepath.Dir(b) {
		t.Fatalf("two different media share a directory: %q", filepath.Dir(a))
	}
}

// The same file queued again keeps its own path, so a resume finds its parts.
func TestTheSameFileKeepsItsPath(t *testing.T) {
	dir := "/downloads"
	first := Path(dir, "chat:9|101", 555, "الحلقة 1", "1080p")
	again := Path(dir, "chat:9|101", 555, "الحلقة 1", "1080p")
	if first != again {
		t.Fatalf("re-queueing moved the file from %q to %q", first, again)
	}
}

// A re-post of the same document has a new message id but the same document id,
// so it must resolve to the same file rather than a second copy.
func TestARepostResolvesToTheSameFile(t *testing.T) {
	dir := "/downloads"
	first := Path(dir, "chat:9|101", 555, "الحلقة 1", "1080p")
	repost := Path(dir, "chat:9|777", 555, "الحلقة 1", "1080p")
	if first != repost {
		t.Fatalf("a re-post went to %q instead of %q", repost, first)
	}
}

// A caption must not be able to steer the file out of the download directory.
func TestANameCannotEscapeTheDirectory(t *testing.T) {
	dir := "/downloads"
	for _, name := range []string{"../../etc/passwd", `..\..\windows\system32`, "..", ".hidden"} {
		p := Path(dir, "chat:9|1", 0, name, "")
		if filepath.Dir(filepath.Dir(p)) != filepath.Clean(dir) {
			t.Fatalf("%q escaped to %q", name, p)
		}
	}
}

// Dots inside a caption are part of the person's file name, not a parent
// segment: separators are already mapped to "-" and leading dots stripped, so
// SafeName must not rewrite ellipses or other interior punctuation.
func TestSafeNameKeepsPunctuation(t *testing.T) {
	for input, want := range map[string]string{
		"Wait... what":      "Wait... what",
		"Episode .. 1":      "Episode .. 1",
		"report..final":     "report..final",
		"Episode ... final": "Episode ... final",
		"../../Episode ..":  "Episode ..",
		"..":                "",
		".hidden":           "hidden",
	} {
		if got := SafeName(input); got != want {
			t.Fatalf("SafeName(%q) = %q, want %q", input, got, want)
		}
	}
	if got := Suffix("a..b"); got != ".a..b.part" {
		t.Fatalf("Suffix changed punctuation: %q", got)
	}
	p := Path("/downloads", "chat:9|1", 0, "../../Episode ..", "576p")
	if filepath.Dir(filepath.Dir(p)) != filepath.Clean("/downloads") || filepath.Base(p) != "Episode ...576p.part" {
		t.Fatalf("safe punctuation changed the path: %q", p)
	}
}
