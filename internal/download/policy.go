package download

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// PreferencesFile is the file the shell keeps this device's download choice in.
// It sits beside the core's own config, in the same per-user state directory, so
// both ends read the same answer.
const PreferencesFile = "download-preferences.json"

// maxPreferences bounds the read: the file holds a flag and one path.
const maxPreferences = 16 * 1024

// Folder answers the folder this person chose for downloads, and whether they
// chose one at all.
//
// The file belongs to the shell, which writes it after the native picker: a
// flag saying whether to ask each time, and the folder it was given. Background
// work cannot open a picker per file, so what matters here is the folder: when
// there is one, downloads land in it; when there is not, they land where they
// always did. The same rules the shell applies to its own copy are applied here,
// so a file that has been edited by hand cannot point downloads anywhere the
// picker would not have allowed.
func Folder(stateDir string) (string, bool) {
	file, err := os.Open(filepath.Join(stateDir, PreferencesFile))
	if err != nil {
		return "", false
	}
	defer file.Close()
	// One bounded read of the whole file, the way the shell reads it: a file
	// bigger than the bound is refused rather than parsed in part.
	raw, err := io.ReadAll(io.LimitReader(file, maxPreferences+1))
	if err != nil || len(raw) > maxPreferences {
		return "", false
	}
	var value struct {
		AlwaysAsk *bool   `json:"always_ask"`
		Folder    *string `json:"folder"`
	}
	if err := json.Unmarshal(raw, &value); err != nil || value.AlwaysAsk == nil {
		return "", false
	}
	if value.Folder == nil || *value.Folder == "" || len(*value.Folder) > 3800 {
		return "", false
	}
	path := *value.Folder
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return "", false
	}
	return path, true
}

// ErrFolderUnavailable is the answer when the folder this person chose cannot be
// used any more: it is gone, it is not a folder, or it is no longer a plain local
// one.
var ErrFolderUnavailable = errors.New("The download folder you chose is no longer available. Choose another one in Settings.")

// UsableFolder checks that a chosen folder is a destination this app can write
// to, with the same rule the shell applies before it offers the folder to a
// video save: the folder exists, it is a directory, and it is a plain local path
// with nothing standing in for it.
//
// A lexical path is not enough on its own. The picker hands back a real
// directory, and a path that resolves somewhere else - through a symbolic link
// or, on Windows, a junction - is not the folder the person chose. Refusing is
// the point: a download that quietly lands somewhere else is worse than one that
// says the folder is gone.
func UsableFolder(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return ErrFolderUnavailable
	}
	if !info.IsDir() {
		return ErrFolderUnavailable
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return ErrFolderUnavailable
	}
	// Windows paths come back from the picker in whatever case the person's disk
	// shows, so the comparison there is case-insensitive; everywhere else a
	// resolved path that differs is a link standing in for the folder.
	same := resolved == path
	if runtime.GOOS == "windows" {
		same = strings.EqualFold(resolved, path)
	}
	if !same {
		return ErrFolderUnavailable
	}
	return nil
}
