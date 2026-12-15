// The Windows installer embeds this helper to remove Uno's local sign-in
// tokens after full uninstall without touching profile caches or downloads.
package main

import (
	"errors"
	"io/fs"
	"os"
	"strings"
)

// missingOrRegularParent never follows redirected or non-directory app paths.
func missingOrRegularParent(root *os.Root, name string) (bool, error) {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return info.IsDir(), nil
}

func accountSessionName(name string) bool {
	const idLen = 32
	if len(name) <= idLen || strings.IndexFunc(name[:idLen], func(r rune) bool {
		return !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f')
	}) >= 0 {
		return false
	}
	switch name[idLen:] {
	case ".bin", ".bin.tmp", ".json", ".json.tmp":
		return true
	default:
		return false
	}
}

func removeRegular(root *os.Root, name string) error {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) || err == nil && !info.Mode().IsRegular() {
		return nil
	}
	if err != nil {
		return err
	}
	err = root.Remove(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

func cleanup(configDir string) error {
	config, err := os.OpenRoot(configDir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer config.Close()

	ok, err := missingOrRegularParent(config, "uno")
	if err != nil || !ok {
		return err
	}
	uno, err := config.OpenRoot("uno")
	if err != nil {
		return err
	}
	defer uno.Close()

	var removalErr error
	// The legacy MSI component still handles session.bin and session.json.
	for _, name := range []string{"session.bin.tmp", "session.json.tmp"} {
		removalErr = errors.Join(removalErr, removeRegular(uno, name))
	}

	ok, err = missingOrRegularParent(uno, "account-sessions")
	if err != nil || !ok {
		return errors.Join(removalErr, err)
	}
	sessions, err := uno.OpenRoot("account-sessions")
	if err != nil {
		return errors.Join(removalErr, err)
	}
	defer sessions.Close()

	names, err := fs.ReadDir(sessions.FS(), ".")
	if err != nil {
		return errors.Join(removalErr, err)
	}
	for _, entry := range names {
		if name := entry.Name(); accountSessionName(name) {
			removalErr = errors.Join(removalErr, removeRegular(sessions, name))
		}
	}
	return removalErr
}
