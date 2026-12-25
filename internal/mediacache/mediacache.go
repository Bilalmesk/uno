// Package mediacache counts and clears the media this device fetched.
//
// The files are copies: Telegram's own copy is untouched, and a message that
// needs one fetches it again. Only the app's media directory is walked, so a
// file the reader saved from a message is never counted or removed.
package mediacache

import (
	"io/fs"
	"os"
	"path/filepath"
)

// Stats is what the cache holds: how many files, and how much room they take.
type Stats struct {
	Bytes int64 `json:"bytes"`
	Files int   `json:"files"`
}

// Measure counts the regular files under dir and the room they take. A missing
// directory is an empty cache, not an error: nothing was fetched yet.
func Measure(dir string) (Stats, error) {
	var stats Stats
	if dir == "" {
		return stats, nil
	}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if os.IsNotExist(walkErr) {
				return nil
			}
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			if os.IsNotExist(ierr) {
				return nil
			}
			return ierr
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		stats.Files++
		stats.Bytes += info.Size()
		return nil
	})
	if os.IsNotExist(err) {
		return Stats{}, nil
	}
	return stats, err
}

// Clear removes what Measure counts and reports what it freed. The directory
// itself stays, empty, because the downloader writes into it.
func Clear(dir string) (Stats, error) {
	if dir == "" {
		return Stats{}, nil
	}
	freed, err := Measure(dir)
	if err != nil {
		return Stats{}, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return Stats{}, nil
		}
		return Stats{}, err
	}
	for _, entry := range entries {
		if rerr := os.RemoveAll(filepath.Join(dir, entry.Name())); rerr != nil {
			return Stats{}, rerr
		}
	}
	return freed, nil
}
