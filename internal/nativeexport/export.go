// Package nativeexport handles the trusted shell context and atomic publication
// of an explicitly picked video export.
package nativeexport

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const Path = "/api/video/save"

// rootedPath is the shape of every path passed to the filesystem: rooted on
// either platform. Destination and lockDownloadDir remain the full check.
var rootedPath = regexp.MustCompile(`^(?:[A-Za-z]:)?[\\/]`)

type pickerKey struct{}

// WithPicker is the exact native video-export grant; the shell provides a
// target from its Save picker or its own previously chosen folder policy.
func WithPicker(ctx context.Context) context.Context {
	return context.WithValue(ctx, pickerKey{}, true)
}
func FromPicker(ctx context.Context) bool { return ctx.Value(pickerKey{}) == true }

var ErrExists = errors.New("That name already exists. Choose a different filename.")

func Destination(path string) bool {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || len(path) > 4096 || strings.ContainsRune(path, 0) {
		return false
	}
	if runtime.GOOS == "windows" {
		volume := filepath.VolumeName(path)
		// Reject device namespaces and alternate streams (even when manually
		// entered in the picker). Only ordinary Windows paths are supported.
		if (len(volume) >= 3 && (volume[2] == '?' || volume[2] == '.')) ||
			strings.Contains(strings.TrimPrefix(path, volume), ":") {
			return false
		}
	}
	return videoExtension(path)
}

func videoExtension(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".mp4", ".mkv", ".webm", ".mov", ".avi", ".mpeg", ".mpg", ".m4v", ".3gp", ".ts":
		return true
	default:
		return false
	}
}

// PublishStagedFile exposes the same-directory, no-replace filesystem
// primitive. The caller owns the staged file, has closed it, and has already
// checked completion and any feature-specific authorization. On Windows it
// moves the source; elsewhere it links it for the caller to clean up.
func PublishStagedFile(from, to string) error { return publish(from, to) }

// WriteVideo never leaves an incomplete output under the user's chosen name
// and never overwrites an existing file, even if a new file races the picker.
func WriteVideo(ctx context.Context, path string, size int64, fetch func(context.Context, *os.File) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !rootedPath.MatchString(path) {
		return errors.New("Choose an absolute path with a supported video extension.")
	}
	if !Destination(path) || size <= 0 {
		return errors.New("Choose an absolute path with a supported video extension.")
	}
	if _, err := os.Lstat(path); err == nil {
		return ErrExists
	} else if !errors.Is(err, os.ErrNotExist) {
		return errors.New("Uno could not use the selected destination.")
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".uno-video-*.part")
	if err != nil {
		return errors.New("Uno could not write to the selected folder.")
	}
	defer func() {
		_ = temp.Close()
		_ = os.Remove(temp.Name())
	}()
	if err := fetch(ctx, temp); err != nil {
		return err
	}
	stat, err := temp.Stat()
	if err != nil || stat.Size() != size {
		return errors.New("The video transfer was incomplete. No file was saved.")
	}
	if err = temp.Sync(); err != nil {
		return errors.New("Uno could not finish writing the video.")
	}
	if err = temp.Close(); err != nil {
		return errors.New("Uno could not finish writing the video.")
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	if err = publish(temp.Name(), path); err != nil {
		if errors.Is(err, os.ErrExist) {
			return ErrExists
		}
		// The reason MoveFile gave is the only thing that says why a publish
		// failed, and this used to throw it away, which is why a Windows run
		// could only report the sentence. %w keeps it in the chain and puts the
		// system's own words in front of whoever reads the failure.
		return fmt.Errorf("Uno could not publish the video in the chosen folder: %w", err)
	}
	return nil
}
