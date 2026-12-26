package download

import (
	"os"
	"path/filepath"
	"testing"
)

// A folder this person chose is where background downloads land; anything the
// picker would not have produced is not a folder.
func TestFolderReadsTheChoiceTheShellRecorded(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, PreferencesFile), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	// No file: nothing was ever chosen, so the default stands.
	if path, ok := Folder(dir); ok || path != "" {
		t.Fatalf("Folder with no file = %q, %v; want no choice", path, ok)
	}

	// A chosen folder, with the flag either way: the folder is what matters to
	// background work, which cannot open a picker per file.
	for _, body := range []string{
		`{"always_ask":false,"folder":"/home/karim/Videos"}`,
		`{"always_ask":true,"folder":"/home/karim/Videos"}`,
	} {
		write("prefs", body)
		path, ok := Folder(dir)
		if !ok || path != "/home/karim/Videos" {
			t.Fatalf("Folder(%s) = %q, %v; want the chosen folder", body, path, ok)
		}
	}

	// The default: no folder named.
	write("prefs", `{"always_ask":true,"folder":null}`)
	if path, ok := Folder(dir); ok || path != "" {
		t.Fatalf("Folder with no folder = %q, %v; want no choice", path, ok)
	}

	// What the picker could not have produced is not a folder: a relative path,
	// an unclean one, and a file with no flag at all.
	for _, body := range []string{
		`{"always_ask":false,"folder":"Videos"}`,
		`{"always_ask":false,"folder":"/home/karim/../Videos"}`,
		`{"folder":"/home/karim/Videos"}`,
		`{"always_ask":false,"folder":""}`,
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
