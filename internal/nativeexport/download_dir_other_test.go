//go:build !windows

package nativeexport

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestAutomaticVideoRejectsDirectoryLinks(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "unrelated")
	if err := os.Mkdir(target, 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, DefaultDownloadFolder)
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	known := func() (string, error) { return root, nil }
	for _, custom := range []string{"", link} {
		if err := writeAutomaticVideo(t.Context(), custom, "sample.mp4", 4, known, func(context.Context, *os.File) error { t.Fatal("link reached transfer"); return nil }); !errors.Is(err, ErrDownloadFolder) {
			t.Fatalf("link not refused: %v", err)
		}
	}
	entries, err := os.ReadDir(target)
	if err != nil || len(entries) != 0 {
		t.Fatalf("wrote through link: %v/%v", entries, err)
	}
}
