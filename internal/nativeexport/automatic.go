package nativeexport

import (
	"context"
	"errors"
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
	return writePinnedAutomaticVideo(ctx, directory, filename, size, fetch)
}

func validVideoFilename(filename string) bool {
	return !(filename == "" || filename != filepath.Base(filename) || strings.ContainsAny(filename, "\\/:\x00") || !videoExtension(filename))
}

func validLocalDir(path string) bool {
	return filepath.IsAbs(path) && filepath.Clean(path) == path && len(path) <= 3800 && !strings.ContainsRune(path, 0)
}
