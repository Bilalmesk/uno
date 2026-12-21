package test

// The version is written into seven files by hand. A release that bumps six of
// them ships a build whose parts disagree about what it is, and nothing else in
// the tree notices: the interface fixture said 0.1.56 for two releases while the
// core said 0.1.58. This is the test that notices.

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var semver = regexp.MustCompile(`\b[0-9]+\.[0-9]+\.[0-9]+\b`)

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return string(b)
}

// onlyVersion is every version-like string in the file, which must be exactly
// the one the release carries.
func onlyVersion(t *testing.T, root, name string, want string) {
	t.Helper()
	body := readFile(t, filepath.Join(root, name))
	for _, found := range semver.FindAllString(body, -1) {
		if found != want {
			t.Errorf("%s carries %s, not %s", name, found, want)
		}
	}
}

func TestEveryFileThatCarriesTheVersionAgrees(t *testing.T) {
	root := ".."
	server := readFile(t, filepath.Join(root, "internal", "server", "server.go"))
	found := regexp.MustCompile(`Version = "([0-9]+\.[0-9]+\.[0-9]+)"`).FindStringSubmatch(server)
	if found == nil {
		t.Fatal("internal/server/server.go no longer names the version")
	}
	version := found[1]

	onlyVersion(t, root, filepath.Join("internal", "server", "server.go"), version)
	onlyVersion(t, root, filepath.Join("internal", "tg", "manager.go"), version)
	onlyVersion(t, root, filepath.Join("packaging", "bundle.wxs"), version)
	onlyVersion(t, root, filepath.Join("packaging", "uno.wxs"), version)
	// The workflow names the installers it builds and publishes, so every
	// installer name has to carry this version. Other versions in the file are
	// the toolchain's and are not this test's business.
	workflow := readFile(t, filepath.Join(root, ".github", "workflows", "build.yml"))
	for _, name := range regexp.MustCompile(`uno-([0-9]+\.[0-9]+\.[0-9]+)-x64\.msi|Uno-Setup-([0-9]+\.[0-9]+\.[0-9]+)\.exe`).FindAllStringSubmatch(workflow, -1) {
		if got := name[1] + name[2]; got != version {
			t.Errorf("build.yml names an installer for %s, not %s", got, version)
		}
	}
	onlyVersion(t, root, filepath.Join("shell", "Cargo.toml"), version)

	// Cargo.lock carries a version for every crate in the tree, so only the
	// shell's own package is read.
	lock := readFile(t, filepath.Join(root, "shell", "Cargo.lock"))
	block := regexp.MustCompile(`(?s)\[\[package\]\]\nname = "uno-shell"\nversion = "([^"]+)"`).FindStringSubmatch(lock)
	if block == nil || block[1] != version {
		t.Fatalf("shell/Cargo.lock disagrees with the core: %v against %s", block, version)
	}

	// The release notes are part of the version: a tag without notes publishes
	// an empty page.
	notes := filepath.Join(root, "releases", "v"+version+".md")
	if _, err := os.Stat(notes); err != nil {
		t.Fatalf("no notes for %s: %v", version, err)
	}
	if !strings.Contains(readFile(t, notes), version) {
		t.Errorf("releases/v%s.md does not name %s", version, version)
	}
}

// A release note that adopts the app's marker format must carry one valid
// bounded pair, because the publish job only checks that the notes file
// exists. A legacy note with neither marker is left alone and stays readable
// in full, capped by the app.
func TestReleaseNotesMarkersAreValidWhenUsed(t *testing.T) {
	root := ".."
	core := readFile(t, filepath.Join(root, "internal", "server", "server.go"))
	version := regexp.MustCompile(`Version = "([0-9]+\.[0-9]+\.[0-9]+)"`).FindStringSubmatch(core)[1]
	body := readFile(t, filepath.Join(root, "releases", "v"+version+".md"))
	const startMarker, endMarker = "<!-- uno-whats-new:start -->", "<!-- uno-whats-new:end -->"
	if !strings.Contains(body, startMarker) && !strings.Contains(body, endMarker) {
		return
	}
	if strings.Count(body, startMarker) != 1 || strings.Count(body, endMarker) != 1 {
		t.Fatalf("releases/v%s.md must carry exactly one start and one end marker", version)
	}
	lines := strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n")
	open, close := -1, -1
	for i, line := range lines {
		switch strings.TrimSpace(line) {
		case startMarker:
			open = i
		case endMarker:
			close = i
		}
	}
	if open < 0 || close < 0 || open >= close {
		t.Fatalf("releases/v%s.md markers must stand alone on separate ordered lines", version)
	}
	summary := strings.TrimSpace(strings.Join(lines[open+1:close], "\n"))
	if summary == "" || len([]rune(summary)) > 12000 {
		t.Fatalf("releases/v%s.md marked summary must be nonempty and at most 12,000 characters (got %d)", version, len([]rune(summary)))
	}
}

func TestTheInterfaceFixturesReportTheCoreVersion(t *testing.T) {
	// The stub reads the version from the core, so it cannot drift. The report
	// fixture in the interface suite is a literal, and this is what keeps it
	// honest: it must equal what the stub reports.
	root := ".."
	core := readFile(t, filepath.Join(root, "internal", "server", "server.go"))
	version := regexp.MustCompile(`Version = "([0-9]+\.[0-9]+\.[0-9]+)"`).FindStringSubmatch(core)[1]
	fixture := readFile(t, filepath.Join(root, "test", "ui", "diagnostics.js"))
	if !strings.Contains(fixture, "version: '"+version+"'") {
		t.Errorf("test/ui/diagnostics.js does not report %s; a bumped release leaves the fixture behind", version)
	}
	stub := readFile(t, filepath.Join(root, "test", "ui", "stub.py"))
	if !strings.Contains(stub, "core_version()") {
		t.Error("test/ui/stub.py no longer reads the version from the core")
	}
	// Every version the fixture serves has to be the core's, so any literal in
	// a version field is a lie waiting to be believed. The chat text the
	// fixture ships may mention a release and is not this test's business.
	for _, literal := range regexp.MustCompile(`"version":\s*"([^"]+)"`).FindAllStringSubmatch(stub, -1) {
		t.Errorf("test/ui/stub.py serves version %q from a literal; it must serve VERSION", literal[1])
	}
}
