package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProofMarkersCannotLeaveTheFixtureDirectory(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "fixture")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	f := &fixture{dir: dir, scope: scopeA}
	f.mark("../escaped", map[string]string{"scope": "synthetic"})
	if _, err := os.Stat(filepath.Join(dir, "escaped.json")); err != nil {
		t.Fatalf("expected marker inside fixture dir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(base, "escaped.json")); !os.IsNotExist(err) {
		t.Fatalf("marker escaped fixture dir: %v", err)
	}
}
