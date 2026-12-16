package tg

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var errPhotoCache = errors.New("Uno could not cache this photo")

// Stage a complete image outside its visible name. Both variants and each
// replacement photo have distinct paths, even if the first download ends late.
func (m *Manager) writePhotoRevision(ctx context.Context, prior store.Message, loc tg.InputFileLocationClass,
	build func(tg.InputFileLocationClass) (*downloader.Builder, error), path string) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".photo-*")
	if err != nil {
		return errPhotoCache
	}
	defer os.Remove(f.Name())
	if err := f.Close(); err != nil {
		return errPhotoCache
	}
	builder, err := build(loc)
	if err != nil {
		return err
	}
	if _, err = builder.ToPath(ctx, f.Name()); err != nil {
		var pathErr *os.PathError
		if errors.As(err, &pathErr) {
			return errPhotoCache
		}
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	latest, err := m.st.GetMessage(prior.PeerKey, prior.MsgID)
	if err != nil || latest.PhotoRevision != prior.PhotoRevision || latest.TTL != prior.TTL || latest.Deleted != prior.Deleted {
		return errPhotoChanged
	}
	st, err := os.Stat(f.Name())
	if err != nil || st.Size() <= 0 {
		return errPhotoCache
	}
	if err := os.Rename(f.Name(), path); err != nil {
		return errPhotoCache
	}
	return nil
}
