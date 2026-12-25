// Package mediacache counts and clears the media this device fetched.
//
// The files are copies: Telegram's own copy is untouched, and a message that
// needs one fetches it again. Only the app's media directory is walked, so a
// file the reader saved from a message is never counted or removed.
package mediacache

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// Stats is what the cache holds: how many files, and how much room they take.
type Stats struct {
	Bytes int64 `json:"bytes"`
	Files int   `json:"files"`
}

// Measure and Clear use the same traversal. Never follow a substituted
// media directory or unlink an entry outside the directory we inspected.
func Measure(dir string) (Stats, error) { return visit(dir, false) }

func Clear(dir string) (Stats, error) { return visit(dir, true) }

func visit(dir string, clear bool) (Stats, error) {
	var stats Stats
	if dir == "" {
		return stats, nil
	}
	before, err := os.Lstat(dir)
	if os.IsNotExist(err) {
		return stats, nil
	}
	if err != nil {
		return stats, err
	}
	if !before.IsDir() || before.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return stats, errors.New("invalid media directory")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return stats, err
	}
	defer root.Close()
	current, err := root.Stat(".")
	if err != nil || !os.SameFile(before, current) {
		return stats, errors.New("media directory changed")
	}
	err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !entry.Type().IsRegular() {
			return nil
		}
		local, err := filepath.Localize(name)
		if err != nil {
			return err
		}
		info, err := root.Lstat(local)
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		if clear {
			if err := root.Remove(local); err != nil {
				if os.IsNotExist(err) {
					return nil
				}
				return err
			}
		}
		stats.Files++
		stats.Bytes += info.Size()
		return nil
	})
	return stats, err
}
