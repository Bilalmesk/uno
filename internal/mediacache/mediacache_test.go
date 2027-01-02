package mediacache

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func write(t *testing.T, path string, size int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, make([]byte, size), 0o600); err != nil {
		t.Fatal(err)
	}
}

// What the Storage panel shows is what the downloader left: every file under the
// media directory, nested ones included.
func TestMeasureCountsWhatTheDownloaderLeft(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "media")
	write(t, filepath.Join(dir, "a.jpg"), 10)
	write(t, filepath.Join(dir, "nested", "b.mp4"), 32)
	got, err := Measure(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got.Files != 2 || got.Bytes != 42 {
		t.Fatalf("measured %+v, want 2 files and 42 bytes", got)
	}
}

// A profile that has fetched nothing is an empty cache, not a failure.
func TestMeasureOfAMissingDirectoryIsEmpty(t *testing.T) {
	got, err := Measure(filepath.Join(t.TempDir(), "media"))
	if err != nil {
		t.Fatal(err)
	}
	if got.Files != 0 || got.Bytes != 0 {
		t.Fatalf("measured %+v, want nothing", got)
	}
}

// Clearing frees exactly what it reported, leaves the directory for the next
// download, and touches nothing outside it.
func TestClearFreesWhatItReportedAndKeepsTheDirectory(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "media")
	write(t, filepath.Join(dir, "a.jpg"), 10)
	write(t, filepath.Join(dir, "nested", "b.mp4"), 32)
	saved := filepath.Join(root, "saved", "kept.pdf")
	write(t, saved, 7)

	freed, err := Clear(dir)
	if err != nil {
		t.Fatal(err)
	}
	if freed.Files != 2 || freed.Bytes != 42 {
		t.Fatalf("freed %+v, want 2 files and 42 bytes", freed)
	}
	after, err := Measure(dir)
	if err != nil {
		t.Fatal(err)
	}
	if after.Files != 0 || after.Bytes != 0 {
		t.Fatalf("the cache still holds %+v", after)
	}
	if info, serr := os.Stat(dir); serr != nil || !info.IsDir() {
		t.Fatalf("the media directory is gone: %v", serr)
	}
	if _, serr := os.Stat(saved); serr != nil {
		t.Fatalf("a file the reader saved was removed: %v", serr)
	}
}

func TestClearRefusesLinkedRootAndSkipsLinkedChildren(t *testing.T) {
	base := t.TempDir()
	saved := filepath.Join(base, "saved")
	file := filepath.Join(saved, "message.pdf")
	write(t, file, 42)
	link := filepath.Join(base, "media")
	if err := os.Symlink(saved, link); err != nil {
		t.Skipf("directory links unavailable: %v", err)
	}
	if _, err := Clear(link); err == nil {
		t.Fatal("accepted linked cache directory")
	}
	dir := filepath.Join(base, "real")
	write(t, filepath.Join(dir, "photo.jpg"), 7)
	if err := os.Symlink(saved, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	got, err := Clear(dir)
	if err != nil || got.Files != 1 || got.Bytes != 7 {
		t.Fatalf("cleared %+v: %v", got, err)
	}
	if info, err := os.Stat(file); err != nil || info.Size() != 42 {
		t.Fatal("saved file was changed")
	}
}

func TestTrimOnlyIdleManagedFiles(t *testing.T) {
	dir := t.TempDir()
	const base = "1234567890abcdef1234567890abcdef_"
	old := filepath.Join(dir, base+"1_t.jpg")
	recent := filepath.Join(dir, base+"2_f.mp4")
	kept := filepath.Join(dir, base+"3_t_1234567890abcdef1234567890abcdef.jpg")
	other := filepath.Join(dir, "export.jpg")
	for i, name := range []string{old, kept, other, recent} {
		write(t, name, 12)
		if name != recent {
			past := time.Now().Add(time.Duration(i-6) * time.Hour)
			if err := os.Chtimes(name, past, past); err != nil {
				t.Fatal(err)
			}
		}
	}
	var use sync.RWMutex
	use.RLock()
	err := Trim(dir, 24, &use)
	use.RUnlock()
	if !errors.Is(err, ErrInUse) {
		t.Fatalf("lease ignored: %v", err)
	}
	if _, err := os.Stat(old); err != nil {
		t.Fatal(err)
	}
	if err := Trim(dir, 24, &use); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("oldest retained")
	}
	for _, name := range []string{kept, other, recent} {
		if _, err := os.Stat(name); err != nil {
			t.Fatal(err)
		}
	}
	if err := Trim(dir, 0, &use); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(recent); err != nil {
		t.Fatal("new file evicted during handoff")
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatal("unmanaged file evicted")
	}
}
