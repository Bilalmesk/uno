package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCleanupOnlyDeletesUnoSessionFiles(t *testing.T) {
	root := t.TempDir()
	id := strings.Repeat("ab12", 8)
	otherID := strings.Repeat("cd34", 8)
	remove := []string{
		"uno/session.bin.tmp", "uno/session.json.tmp",
		"uno/account-sessions/" + id + ".bin",
		"uno/account-sessions/" + id + ".bin.tmp",
		"uno/account-sessions/" + otherID + ".json",
		"uno/account-sessions/" + otherID + ".json.tmp",
	}
	keep := []string{
		"uno/session.bin", "uno/session.json", // Owned by existing MSI component.
		"uno/config.json", "uno/accounts/" + id + "/uno.db",
		"uno/accounts/" + id + "/config.json", "uno/downloads/keep.txt",
		"uno/account-sessions/notes.bin", "uno/account-sessions/" + id + ".bak",
		"uno/account-sessions/" + strings.ToUpper(id) + ".bin.backup",
		"uno/account-sessions/" + id[1:] + ".json",
		"uno/account-sessions/" + strings.Repeat("g", 32) + ".bin",
		"uno/account-sessions/" + strings.Repeat("1", 32) + ".json/keep.txt",
		"uno/account-sessions/nested/" + id + ".bin",
	}
	for _, name := range append(remove, keep...) {
		writeMarker(t, root, name)
	}
	for i := 0; i < 2; i++ {
		if err := cleanup(root); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range remove {
		if _, err := os.Lstat(filepath.Join(root, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("session artifact still present: %s (%v)", name, err)
		}
	}
	for _, name := range keep {
		marker, err := os.ReadFile(filepath.Join(root, name))
		if err != nil || string(marker) != "synthetic" {
			t.Errorf("unrelated file changed: %s (%q, %v)", name, marker, err)
		}
	}
}

func TestCleanupDoesNotFollowRedirectedAppDirectories(t *testing.T) {
	for _, name := range []string{"uno", "uno/account-sessions"} {
		t.Run(name, func(t *testing.T) {
			root, external := t.TempDir(), t.TempDir()
			marker := strings.Repeat("1", 32) + ".bin"
			if name == "uno" {
				marker = "account-sessions/" + marker
			}
			writeMarker(t, external, marker)
			link := filepath.Join(root, name)
			if err := os.MkdirAll(filepath.Dir(link), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(external, link); err != nil {
				t.Skipf("symbolic links are unavailable: %v", err)
			}
			if err := cleanup(root); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(filepath.Join(external, marker)); err != nil {
				t.Fatal("redirected session target was touched:", err)
			}
		})
	}
}

func writeMarker(t *testing.T, root, name string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
}
