package tg

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

var errPhotoCache = errors.New("Uno could not cache this photo")

// errPeerKey refuses a peer key that cannot be part of a file path. Every key
// reaching here was produced by PeerKey from a Telegram peer, so this is
// defence in depth: it keeps a key from choosing a directory if one ever
// arrives from somewhere else, rather than fixing a hole that exists today.
var errPeerKey = errors.New("Uno could not cache this attachment")

// safePeerKey rejects a separator or a parent reference in a peer key before
// the key is turned into a cache path.
func safePeerKey(peerKey string) error {
	if peerKey == "" || strings.ContainsAny(peerKey, `/\`) || strings.Contains(peerKey, "..") {
		return errPeerKey
	}
	return nil
}

// containedIn returns the cleaned path only when it stays inside dir. A cache
// name is built from a peer key, so the directory it lands in is checked here
// rather than assumed, and the checked path is the one used at the sink.
func containedIn(dir, path string) (string, error) {
	clean := filepath.Clean(path)
	rel, err := filepath.Rel(filepath.Clean(dir), clean)
	if err != nil || rel == "." || rel == ".." || filepath.IsAbs(rel) ||
		strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errPeerKey
	}
	return clean, nil
}

// Stage a complete image outside its visible name. Both variants and each
// replacement photo have distinct paths, even if the first download ends late.
func (m *Manager) writePhotoRevision(ctx context.Context, prior store.Message, loc tg.InputFileLocationClass,
	build func(tg.InputFileLocationClass) (*downloader.Builder, error), dir, path string) error {
	if err := safePeerKey(prior.PeerKey); err != nil {
		return err
	}
	path, err := containedIn(dir, path)
	if err != nil {
		return err
	}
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
