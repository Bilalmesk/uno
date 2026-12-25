package mediacache

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestClearRootSymlinkNeverTouchesSavedFixture(t *testing.T) {
	root := t.TempDir()
	saved := filepath.Join(root, "saved")
	if err := os.Mkdir(saved, 0700); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(saved, "DUMMY-USER-SAVED.txt")
	if err := os.WriteFile(target, []byte("DUMMY-SAVED"), 0600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "media")
	if err := os.Symlink(saved, alias); err != nil {
		t.Fatal(err)
	}
	before, err := Measure(alias)
	if err != nil {
		t.Fatal(err)
	}
	freed, clearErr := Clear(alias)
	contents, readErr := os.ReadFile(target)
	t.Logf("CACHE_ROOT_LINK measured=%d freed=%d saved_exists=%t clear_err=%v", before.Files, freed.Files, readErr == nil, clearErr)
	if readErr != nil || string(contents) != "DUMMY-SAVED" {
		t.Fatal("CACHE_ROOT_LINK clearing the alias deleted external saved fixture")
	}
}

func TestClearDuringOpenWriterKeepsOwnedBusyFixture(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "DUMMY-IN-FLIGHT")
	writer, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	if _, err := writer.WriteString("part1"); err != nil {
		t.Fatal(err)
	}
	freed, clearErr := Clear(root)
	_, writeErr := writer.WriteString("part2")
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	data, readErr := os.ReadFile(path)
	t.Logf("CACHE_WRITER freed=%d clear_err=%v write_ok=%t reopen=%t", freed.Files, clearErr, writeErr == nil, readErr == nil)
	if writeErr == nil && errors.Is(readErr, os.ErrNotExist) {
		t.Fatal("CACHE_WRITER completed write has no pathname after clear")
	}
	if writeErr == nil && (readErr != nil || string(data) != "part1part2") {
		t.Fatal("CACHE_WRITER completed bytes not intact")
	}
}

func TestClearAfterPathLookupBreaksPendingOpen(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "DUMMY-READY")
	if err := os.WriteFile(path, []byte("READY"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	// Models the unleased path returned by MediaFile before its consumer opens.
	freed, clearErr := Clear(root)
	f, openErr := os.Open(path)
	if f != nil {
		f.Close()
	}
	t.Logf("CACHE_PENDING_OPEN freed=%d clear_err=%v open_ok=%t", freed.Files, clearErr, openErr == nil)
	if openErr != nil {
		t.Fatal("CACHE_PENDING_OPEN path removed between lookup and open")
	}
}
