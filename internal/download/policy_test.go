package download

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A folder this person chose is where background downloads land; anything the
// picker would not have produced is not a folder.
func TestFolderReadsTheChoiceTheShellRecorded(t *testing.T) {
	dir := t.TempDir()
	chosen := filepath.Join(t.TempDir(), "Chosen Folder")
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, PreferencesFile), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// The path is built here and encoded by the same encoder the shell's own
	// JSON goes through, so a Windows path with backslashes is a path and not a
	// broken string.
	prefs := func(ask bool, folder *string) string {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"always_ask": ask, "folder": folder})
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}

	// No file: nothing was ever chosen, so the default stands.
	if path, ok := Folder(dir); ok || path != "" {
		t.Fatalf("Folder with no file = %q, %v; want no choice", path, ok)
	}

	// A chosen folder, with the flag either way: the folder is what matters to
	// background work, which cannot open a picker per file.
	for _, ask := range []bool{false, true} {
		write("prefs", prefs(ask, &chosen))
		path, ok := Folder(dir)
		if !ok || path != chosen {
			t.Fatalf("Folder(ask=%v) = %q, %v; want the chosen folder %q", ask, path, ok, chosen)
		}
	}

	// The default: no folder named.
	write("prefs", prefs(true, nil))
	if path, ok := Folder(dir); ok || path != "" {
		t.Fatalf("Folder with no folder = %q, %v; want no choice", path, ok)
	}

	// What the picker could not have produced is not a folder: a relative path,
	// an unclean one, and a file with no flag at all.
	// Built by hand: filepath.Join would clean the ".." away and the test would
	// be asserting on a path the picker could have produced.
	sep := string(filepath.Separator)
	relative, unclean, empty := "Videos", chosen+sep+".."+sep+"Videos", ""
	for _, body := range []string{
		prefs(false, &relative),
		prefs(false, &unclean),
		prefs(false, &empty),
		`{"folder":"` + chosen + `"}`,
		`not json`,
	} {
		write("prefs", body)
		if path, ok := Folder(dir); ok || path != "" {
			t.Fatalf("Folder(%s) = %q, %v; want no choice", body, path, ok)
		}
	}

	// A file bigger than the read is refused rather than parsed in part.
	big := make([]byte, maxPreferences+10)
	for i := range big {
		big[i] = ' '
	}
	write("prefs", string(big))
	if path, ok := Folder(dir); ok || path != "" {
		t.Fatalf("Folder with an oversized file = %q, %v; want no choice", path, ok)
	}
}

// A folder is usable when it is the folder the picker handed back: it exists, it
// is a directory, and nothing stands in for it. A path that resolves somewhere
// else is not that folder, and a download that quietly landed there would be
// worse than one that says the folder is gone.
func TestUsableFolderRefusesWhatThePickerWouldNotOffer(t *testing.T) {
	chosen := filepath.Join(t.TempDir(), "Chosen Folder")
	if err := os.MkdirAll(chosen, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := UsableFolder(chosen); err != nil {
		t.Fatalf("a real folder was refused: %v", err)
	}

	if err := UsableFolder(filepath.Join(chosen, "gone")); !errors.Is(err, ErrFolderUnavailable) {
		t.Fatalf("a missing folder = %v, want the unavailable answer", err)
	}

	file := filepath.Join(chosen, "file.mkv")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := UsableFolder(file); !errors.Is(err, ErrFolderUnavailable) {
		t.Fatalf("a file = %v, want the unavailable answer", err)
	}

	// A link standing in for the folder resolves somewhere else, so it is not
	// the folder the picker chose. Creating links is privileged on Windows; a
	// runner that cannot is skipped rather than silently passing.
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(chosen, link); err != nil {
		t.Skipf("cannot create a link on this platform: %v", err)
	}
	if err := UsableFolder(link); !errors.Is(err, ErrFolderUnavailable) {
		t.Fatalf("a link to a folder = %v, want the unavailable answer", err)
	}
}
