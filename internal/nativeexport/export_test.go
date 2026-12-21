package nativeexport

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestRootedPathGuardMatchesBothPlatformRoots(t *testing.T) {
	for _, path := range []string{"/videos/movie.mp4", `C:\Videos\movie.mp4`, "C:/Videos/movie.mp4", `\\server\share\movie.mp4`} {
		if !rootedPath.MatchString(path) {
			t.Fatalf("rootedPath refused %q", path)
		}
	}
	for _, path := range []string{"", "movie.mp4", "../movie.mp4", "C:movie.mp4", "file:/tmp/movie.mp4"} {
		if rootedPath.MatchString(path) {
			t.Fatalf("rootedPath accepted %q", path)
		}
	}
}

func TestWriteVideoRejectsUnsupportedDestinations(t *testing.T) {
	dir := t.TempDir()
	for _, path := range []string{"relative.mp4", filepath.Join("..", "movie.mp4"), filepath.Join(dir, "notes.txt"), dir} {
		if err := WriteVideo(t.Context(), path, 4, func(context.Context, *os.File) error {
			t.Fatal("invalid destination reached transfer")
			return nil
		}); err == nil {
			t.Fatalf("WriteVideo accepted %q", path)
		}
	}
}

func TestVideoExportPublishesOnlyCompleteUncanceledOriginal(t *testing.T) {
	for _, variant := range []string{"success", "short", "canceled", "collision", "failure", "occupied"} {
		t.Run(variant, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "my saved video.mp4")
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if variant == "occupied" {
				if err := os.WriteFile(path, []byte("untouched"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			err := WriteVideo(ctx, path, 4, func(_ context.Context, out *os.File) error {
				if variant == "occupied" {
					t.Fatal("download started even though destination already exists")
				}
				if variant == "canceled" {
					cancel()
				}
				if variant == "collision" {
					if err := os.WriteFile(path, []byte("untouched"), 0600); err != nil {
						t.Fatal(err)
					}
				}
				if variant == "failure" {
					return errors.New("fake transfer failure")
				}
				data := "file"
				if variant == "short" {
					data = "bad"
				}
				_, err := out.WriteString(data)
				return err
			})
			saved, readErr := os.ReadFile(path)
			switch variant {
			case "success":
				if err != nil || readErr != nil || string(saved) != "file" {
					t.Fatalf("saved %q: %v %v", saved, err, readErr)
				}
			case "collision", "occupied":
				if !errors.Is(err, ErrExists) || readErr != nil || string(saved) != "untouched" {
					t.Fatalf("overwrote target: %q %v %v", saved, err, readErr)
				}
			default:
				if err == nil || !errors.Is(readErr, os.ErrNotExist) {
					t.Fatalf("published failed, short or canceled output %+v %v %v", saved, err, readErr)
				}
			}
			if parts, err := filepath.Glob(filepath.Join(dir, ".uno-video-*.part")); err != nil || len(parts) != 0 {
				t.Fatalf("left partial files: %v, %v", parts, err)
			}
		})
	}
}
