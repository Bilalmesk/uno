//go:build windows

package download

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// usableNative is the rule the shell applies on Windows before it offers a
// folder: an ordinary drive-letter path, every ancestor a directory, and none of
// them a reparse point (a junction, a mount point or a link standing in for the
// folder the person chose).
//
// The comparison here is the attributes, not a resolved path: Windows resolves
// an ordinary temporary folder's short name (RUNNER~1) to its long one, and a
// path that came back from the picker with a short name is still the same
// folder. What must be refused is a reparse point, which is what the attribute
// says.
func usableNative(path string) error {
	volume := filepath.VolumeName(path)
	if len(volume) != 2 || volume[1] != ':' {
		return ErrFolderUnavailable
	}
	if strings.Contains(path[len(volume):], ":") {
		return ErrFolderUnavailable
	}
	for ancestor := path; ; {
		info, err := os.Lstat(ancestor)
		if err != nil || !info.IsDir() {
			return ErrFolderUnavailable
		}
		if data, ok := info.Sys().(*syscall.Win32FileAttributeData); ok && data.FileAttributes&0x400 != 0 {
			return ErrFolderUnavailable
		}
		parent := filepath.Dir(ancestor)
		if parent == ancestor {
			break
		}
		ancestor = parent
	}
	return nil
}
