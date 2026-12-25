package tg

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMediaClearDefersWhileInUse(t *testing.T) {
	m := &Manager{dir: t.TempDir()}
	dir := filepath.Join(m.dir, "media")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "photo.jpg")
	release := m.AcquireMedia()
	if err := os.WriteFile(file, []byte("image"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ClearCachedMedia(); err == nil {
		t.Fatal("cleared active cache")
	}
	if _, err := os.ReadFile(file); err != nil {
		t.Fatal(err)
	}
	release()
	stats, err := m.ClearCachedMedia()
	if err != nil || stats.Files != 1 || stats.Bytes != 5 {
		t.Fatalf("clear: %+v %v", stats, err)
	}
}
