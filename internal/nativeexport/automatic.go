package nativeexport

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

var (
	ErrDownloadFolder = errors.New("Uno could not use the download folder. Choose a local folder in Settings or turn on Always ask.")
	ErrVideoType      = errors.New("Uno could not identify this video format. Turn on Always ask to name the file.")
)

const DefaultDownloadFolder = "Telegram Desktop"

// VideoTarget comes only from the native shell, never the renderer. When
// Automatic is set, an empty Path means the Windows Downloads known
// folder. A nonempty Path is a directory chosen in the native picker.
type VideoTarget struct {
	Automatic bool
	Path      string
}

// WriteAutomaticVideo resolves a folder only on an explicitly authorized
// save. Test injection supplies a disposable Downloads root, never a home.
func WriteAutomaticVideo(ctx context.Context, directory, filename string, size int64, fetch func(context.Context, *os.File) error) error {
	return writeAutomaticVideo(ctx, directory, filename, size, downloadsKnownFolder, fetch)
}

func writeAutomaticVideo(ctx context.Context, directory, filename string, size int64, downloads func() (string, error), fetch func(context.Context, *os.File) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !validVideoFilename(filename) || size <= 0 {
		return ErrVideoType
	}
	if directory == "" {
		base, err := downloads()
		if err != nil {
			return ErrDownloadFolder
		}
		release, err := lockDownloadDir(base)
		if err != nil {
			return ErrDownloadFolder
		}
		defer release()
		if err := ctx.Err(); err != nil {
			return err
		}
		directory = filepath.Join(base, DefaultDownloadFolder)
		// Create exactly one leaf. Never recreate a missing custom or redirected
		// Downloads directory, or follow an existing leaf through a link.
		if err := os.Mkdir(directory, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return ErrDownloadFolder
		}
	}
	if !rootedPath.MatchString(directory) {
		return ErrDownloadFolder
	}
	release, err := lockDownloadDir(directory)
	if err != nil {
		return ErrDownloadFolder
	}
	defer release()
	// Two videos called clip.mp4 is ordinary in a chat client, not an edge
	// case, so a taken name gets a number instead of an error. The name is
	// chosen before the transfer starts, which is why this cannot race with
	// itself: the queue writes one file at a time.
	filename = freeName(directory, filename)
	return writePinnedAutomaticVideo(ctx, directory, filename, size, fetch)
}

// freeName returns the name itself when it is free, and otherwise the first
// numbered name in the same folder that is: clip.mp4, clip (2).mp4, clip (3).mp4.
// An existing file is never overwritten and never renamed - the number belongs
// to the new file, not the old one.
func freeName(directory, filename string) string {
	if !nameTaken(filepath.Join(directory, filename)) {
		return filename
	}
	ext := filepath.Ext(filename)
	base := strings.TrimSuffix(filename, ext)
	for n := 2; n <= 999; n++ {
		candidate := fmt.Sprintf("%s (%d)%s", base, n, ext)
		if !nameTaken(filepath.Join(directory, candidate)) {
			return candidate
		}
	}
	return filename
}

func nameTaken(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func validVideoFilename(filename string) bool {
	return !(filename == "" || filename != filepath.Base(filename) || strings.ContainsAny(filename, "\\/:\x00") || !videoExtension(filename))
}

func validLocalDir(path string) bool {
	return filepath.IsAbs(path) && filepath.Clean(path) == path && len(path) <= 3800 && !strings.ContainsRune(path, 0)
}
