//go:build !windows

package nativeexport

import (
	"context"
	"os"
	"path/filepath"
)

func downloadsKnownFolder() (string, error) { return "", ErrDownloadFolder }

// The product shell offers automatic targets only on Windows. This counterpart
// keeps portable synthetic tests useful; reject link paths instead of resolving
// them. HTTP and the standalone browser cannot grant native save authority.
func lockDownloadDir(path string) (func(), error) {
	if !validLocalDir(path) {
		return nil, ErrDownloadFolder
	}
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil || canonical != path {
		return nil, ErrDownloadFolder
	}
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return nil, ErrDownloadFolder
	}
	return func() {}, nil
}

func writePinnedAutomaticVideo(ctx context.Context, directory, filename string, size int64, fetch func(context.Context, *os.File) error) error {
	return WriteVideo(ctx, filepath.Join(directory, filename), size, fetch)
}
