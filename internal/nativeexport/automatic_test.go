package nativeexport

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestAutomaticVideoCreatesOnlyExactDefaultOnSaveAndKeepsExistingFile(t *testing.T) {
	root := t.TempDir()
	// Keep the test independent of a Windows user's actual Downloads folder.
	base := filepath.Join(root, "Synthetic Downloads")
	if err := os.Mkdir(base, 0700); err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(base, DefaultDownloadFolder)
	const filename = "Uno video 123 (ordinary).mp4"
	file := filepath.Join(folder, filename)
	calls := 0
	known := func() (string, error) { calls++; return base, nil }
	fetch := func(_ context.Context, out *os.File) error { _, err := out.WriteString("data"); return err }
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := writeAutomaticVideo(ctx, "", filename, 4, known, fetch); !errors.Is(err, context.Canceled) || calls != 0 {
		t.Fatalf("cancelled selection used Downloads: %v/%d", err, calls)
	}
	for _, name := range []string{"../video.mp4", "sub\\video.mp4", "report.mp4:stream", "not-video.exe", ""} {
		if err := writeAutomaticVideo(t.Context(), "", name, 4, known, fetch); !errors.Is(err, ErrVideoType) || calls != 0 {
			t.Fatalf("invalid name granted a folder: %v/%d", err, calls)
		}
	}
	if _, err := os.Stat(folder); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("created directory before a valid save: %v", err)
	}
	if err := writeAutomaticVideo(t.Context(), "", filename, 4, known, fetch); err != nil || calls != 1 {
		t.Fatalf("default save: %v/%d", err, calls)
	}
	b, err := os.ReadFile(file)
	if err != nil || string(b) != "data" {
		t.Fatalf("wanted exact bytes: %q/%v", b, err)
	}
	if err := writeAutomaticVideo(t.Context(), "", filename, 4, known, func(context.Context, *os.File) error { t.Fatal("duplicate triggered transfer"); return nil }); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate file was not protected: %v", err)
	}
	files, err := os.ReadDir(folder)
	if err != nil || len(files) != 1 || files[0].Name() != filename {
		t.Fatalf("duplicate or temp entries: %v/%v", files, err)
	}
}

func TestAutomaticVideoOnlyUsesExistingApprovedCustomFolder(t *testing.T) {
	root := t.TempDir()
	chosen := filepath.Join(root, "Local folder")
	if err := os.Mkdir(chosen, 0700); err != nil {
		t.Fatal(err)
	}
	known := func() (string, error) { t.Fatal("custom path fell back to default"); return "", nil }
	const filename = "testing.mp4"
	fetch := func(_ context.Context, f *os.File) error { _, err := f.WriteString("data"); return err }
	if err := writeAutomaticVideo(t.Context(), chosen, filename, 4, known, fetch); err != nil {
		t.Fatalf("valid selected folder: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(chosen, filename)); err != nil || string(got) != "data" {
		t.Fatalf("selected destination bytes: %q/%v", got, err)
	}
	for _, path := range []string{"relative", filepath.Join(root, "Missing"), chosen + string(os.PathSeparator) + ".." + string(os.PathSeparator) + "Local folder"} {
		if err := writeAutomaticVideo(t.Context(), path, "refused.mp4", 4, known, func(context.Context, *os.File) error { t.Fatal("invalid folder reached transfer"); return nil }); !errors.Is(err, ErrDownloadFolder) {
			t.Fatalf("invalid folder did not fail closed: %v", err)
		}
	}
	if _, err := os.Stat(filepath.Join(chosen, "refused.mp4")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected file: %v", err)
	}
}
