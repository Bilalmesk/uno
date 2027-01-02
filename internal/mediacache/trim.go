package mediacache

import (
	"errors"
	"os"
	"regexp"
	"sort"
	"sync"
	"time"
)

// Only completed, flat files named by mediaFileRevision belong to this budget.
// Never sweep user exports, staging files, subdirectories or links.
var fetchedName = regexp.MustCompile(`^[0-9a-f]{32}_[1-9][0-9]*_[ft](_[0-9a-f]{32})?\.[a-zA-Z0-9]{1,5}$`)

var ErrInUse = errors.New("media cache in use")

// Trim checks file identity again under the same exclusive lease as Clear.
// Directory enumeration and sorting never block a reader. New files have a
// grace period so a caller can hand a path to the player before its first read.
func Trim(dir string, budget int64, use *sync.RWMutex) error {
	before, err := os.Lstat(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if budget < 0 || !before.IsDir() || before.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return errors.New("invalid cache trim")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	current, err := root.Stat(".")
	if err != nil || !os.SameFile(before, current) {
		return errors.New("media directory changed")
	}
	folder, err := root.Open(".")
	if err != nil {
		return err
	}
	defer folder.Close()
	entries, err := folder.ReadDir(-1)
	if err != nil {
		return err
	}
	var files []os.FileInfo
	var total int64
	cutoff := time.Now().Add(-5 * time.Minute)
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !fetchedName.MatchString(entry.Name()) {
			continue
		}
		info, err := root.Lstat(entry.Name())
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		total += info.Size()
		if info.ModTime().Before(cutoff) {
			files = append(files, info)
		}
	}
	if total <= budget {
		return nil
	}
	sort.Slice(files, func(i, j int) bool { return files[i].ModTime().Before(files[j].ModTime()) })
	for _, file := range files {
		if total <= budget {
			break
		}
		if !use.TryLock() {
			return ErrInUse
		}
		now, err := root.Lstat(file.Name())
		if err == nil && now.Mode().IsRegular() && os.SameFile(now, file) &&
			now.Size() == file.Size() && now.ModTime().Equal(file.ModTime()) {
			err = root.Remove(file.Name())
			if err == nil {
				total -= file.Size()
			}
		}
		use.Unlock()
		if err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}
