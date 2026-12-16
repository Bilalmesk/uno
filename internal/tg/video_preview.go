package tg

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

var (
	errVideoPreviewUnavailable = errors.New("this video preview is no longer available")
	errVideoPreviewCache       = errors.New("Uno could not cache this video preview")
)

// Recovery is deliberately for an existing still, not video playback,
// downloads, kept deletions, or media with a self-destruct timer.
func recoverableVideoPreview(msg store.Message, info MediaInfo) bool {
	return !msg.Deleted && msg.TTL == 0 && msg.MediaKind == "video" &&
		info.Kind == "video" && info.DocID > 0 && info.PhotoID == 0 && info.ThumbType != ""
}

func (m *Manager) downloadVideoPreview(ctx context.Context, client *telegram.Client,
	build func(tg.InputFileLocationClass) (*downloader.Builder, error), cached store.Message, info MediaInfo, path string) error {
	m.mu.Lock()
	self := m.self
	m.mu.Unlock()
	current := func() bool {
		m.mu.Lock()
		same := self != nil && self.ID > 0 && m.self == self && m.client == client && m.state == StateReady
		m.mu.Unlock()
		if !same {
			return false
		}
		latest, err := m.st.GetMessage(cached.PeerKey, cached.MsgID)
		return err == nil && recoverableVideoPreview(latest, info) && latest.MediaJSON == cached.MediaJSON
	}
	refresh := func() (MediaInfo, error) {
		if m.refreshVideoPreview != nil {
			return m.refreshVideoPreview(ctx, cached, info)
		}
		peer, err := m.inputPeer(cached.PeerKey)
		if err != nil || folderPeerKey(peer, 0) != cached.PeerKey {
			return MediaInfo{}, errVideoPreviewUnavailable
		}
		// A renewed reference must come from this exact live video. Use
		// the existing fail-closed check for Telegram's chat and message
		// content-protection flags before attempting a second download.
		return exactSavableVideo(ctx, client.API(), peer, cached.PeerKey, cached.MsgID, info.DocID, self.ID)
	}
	return writeVideoPreview(ctx, info, path, current, refresh, func(loc tg.InputFileLocationClass, out string) error {
		builder, err := build(loc)
		if err != nil {
			return err
		}
		_, err = builder.ToPath(ctx, out)
		return err
	})
}

// Telegram recommends re-reading the original source when the file reference
// expires: https://core.telegram.org/api/file-references. Retry at most once
// and publish only a complete preview; a failed first attempt never becomes
// the cached file.
func writeVideoPreview(ctx context.Context, prior MediaInfo, path string, current func() bool,
	refresh func() (MediaInfo, error), download func(tg.InputFileLocationClass, string) error,
) error {
	check := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !current() {
			return errVideoPreviewUnavailable
		}
		return nil
	}
	if err := check(); err != nil {
		return err
	}
	loc, err := videoPreviewLocation(prior)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".video-preview-*")
	if err != nil {
		return errVideoPreviewCache
	}
	out := tmp.Name()
	defer os.Remove(out)
	if err := tmp.Close(); err != nil {
		return errVideoPreviewCache
	}
	err = download(loc, out)
	if tgerr.Is(err, "FILE_REFERENCE_EXPIRED", "FILE_REFERENCE_INVALID") {
		if err := check(); err != nil {
			return err
		}
		fresh, refreshErr := refresh()
		if refreshErr != nil {
			return refreshErr
		}
		if fresh.DocID != prior.DocID || fresh.ThumbType != prior.ThumbType ||
			fresh.FileRef == "" || fresh.FileRef == prior.FileRef {
			return errVideoPreviewUnavailable
		}
		freshLoc, locErr := videoPreviewLocation(fresh)
		if locErr != nil {
			return locErr
		}
		if err := check(); err != nil {
			return err
		}
		err = download(freshLoc, out)
	}
	if err != nil {
		// A local I/O error must not send the private cache path through
		// the preview response or support diagnostics.
		var localErr *os.PathError
		if errors.As(err, &localErr) {
			return errVideoPreviewCache
		}
		return err
	}
	if err := check(); err != nil {
		return err
	}
	st, err := os.Stat(out)
	if err != nil {
		return errVideoPreviewCache
	}
	if st.Size() == 0 {
		return errVideoPreviewUnavailable
	}
	if err := os.Rename(out, path); err != nil {
		return errVideoPreviewCache
	}
	return nil
}

func videoPreviewLocation(info MediaInfo) (tg.InputFileLocationClass, error) {
	if info.Kind != "video" || info.DocID <= 0 || info.PhotoID != 0 || info.ThumbType == "" {
		return nil, ErrNoMediaThumbnail
	}
	return fileLocation(info, true)
}
