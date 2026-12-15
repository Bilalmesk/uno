package tg

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestProfilePhotoCachePublishesOnlyCompleteFiles(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "profile.jpg")
	interrupted := errors.New("simulated interrupted download")
	err := writeCompleteAvatar(path, func(tmp string) error {
		if err := os.WriteFile(tmp, []byte("partial picture"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("final path is visible while download runs: %v", err)
		}
		return interrupted
	})
	if !errors.Is(err, interrupted) {
		t.Fatalf("interrupted download: %v", err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 0 {
		t.Fatalf("failed download left cache files: %v, %v", entries, err)
	}
	if err := writeCompleteAvatar(path, func(string) error { return nil }); err == nil {
		t.Fatal("an empty download was accepted")
	}
	if err := writeCompleteAvatar(path, func(tmp string) error {
		return os.WriteFile(tmp, []byte("complete picture"), 0o600)
	}); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(path); err != nil || string(raw) != "complete picture" {
		t.Fatalf("read final avatar: %q, %v", raw, err)
	}
}
