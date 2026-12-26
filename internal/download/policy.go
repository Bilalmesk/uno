package download

import (
	"encoding/json"
	"os"
	"path/filepath"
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
	raw := make([]byte, maxPreferences+1)
	n, err := file.Read(raw)
	if err != nil && n == 0 {
		return "", false
	}
	if n > maxPreferences {
		return "", false
	}
	var value struct {
		AlwaysAsk *bool   `json:"always_ask"`
		Folder    *string `json:"folder"`
	}
	if err := json.Unmarshal(raw[:n], &value); err != nil || value.AlwaysAsk == nil {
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
