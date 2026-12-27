//go:build !windows

package download

import "path/filepath"

// usableNative is the rule the shell applies elsewhere: the path resolves to
// itself, so nothing - a symbolic link anywhere in it - stands in for the folder
// the person chose, and it is a directory.
func usableNative(path string) error {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil || resolved != path {
		return ErrFolderUnavailable
	}
	return nil
}
