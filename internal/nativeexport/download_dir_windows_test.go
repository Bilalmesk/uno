//go:build windows

package nativeexport

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestWindowsAutoExportPinsLocalAncestorsAndRejectsJunctions(t *testing.T) {
	dir := t.TempDir()
	chosen := filepath.Join(dir, "picked")
	if err := os.Mkdir(chosen, 0700); err != nil {
		t.Fatal(err)
	}
	release, err := lockDownloadDir(chosen)
	if err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(dir, "moved")
	if err := os.Rename(chosen, other); err == nil {
		release()
		t.Fatal("a directory in active use could be renamed")
	}
	release()
	if err := os.Rename(chosen, other); err != nil {
		t.Fatalf("release did not close our handles: %v", err)
	}
	junction := filepath.Join(dir, DefaultDownloadFolder)
	out, err := exec.Command("cmd.exe", "/d", "/c", "mklink", "/J", junction, other).CombinedOutput()
	if err != nil {
		t.Fatalf("cannot create disposable NTFS junction: %v %s", err, out)
	}
	if cleanup, err := lockDownloadDir(junction); err == nil {
		cleanup()
		t.Fatal("accepted a junction as an automatic download destination")
	}
}

func TestWindowsAutomaticSaveCollisionAndCancelKeepExistingFiles(t *testing.T) {
	for _, scenario := range []string{"complete", "late collision", "cancel", "short transfer"} {
		t.Run(scenario, func(t *testing.T) {
			folder := t.TempDir()
			const name = "fixture vidéo.mp4"
			target := filepath.Join(folder, name)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			err := WriteAutomaticVideo(ctx, folder, name, 4, func(_ context.Context, f *os.File) error {
				value := "data"
				switch scenario {
				case "late collision":
					if err := os.WriteFile(target, []byte("original"), 0600); err != nil {
						t.Fatal(err)
					}
				case "cancel":
					cancel()
				case "short transfer":
					value = "bad"
				}
				_, err := f.WriteString(value)
				return err
			})
			switch scenario {
			case "complete":
				got, readErr := os.ReadFile(target)
				if err != nil || readErr != nil || string(got) != "data" {
					t.Fatalf("completed video: %q, %v, %v", got, err, readErr)
				}
			case "late collision":
				got, readErr := os.ReadFile(target)
				if !errors.Is(err, ErrExists) || readErr != nil || string(got) != "original" {
					t.Fatalf("existing destination: %q, %v, %v", got, err, readErr)
				}
			default:
				_, statErr := os.Stat(target)
				if err == nil || !errors.Is(statErr, os.ErrNotExist) {
					t.Fatalf("failed transfer was published: %v, %v", err, statErr)
				}
				if scenario == "cancel" && !errors.Is(err, context.Canceled) {
					t.Fatalf("cancellation was not surfaced: %v", err)
				}
			}
			files, readErr := os.ReadDir(folder)
			want := 0
			if scenario == "late collision" || scenario == "complete" {
				want = 1
			}
			if readErr != nil || len(files) != want {
				t.Fatalf("staging residue: %v, %v", files, readErr)
			}
		})
	}
}
