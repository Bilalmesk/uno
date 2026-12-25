package tg

import (
	"errors"
	"path/filepath"

	"uno/internal/mediacache"
)

// mediaDir is where this profile's fetched media lives. One place answers it, so
// the Storage panel and the downloader cannot disagree about which files they
// mean.
func (m *Manager) mediaDir() (string, error) {
	if m.dir == "" {
		return "", errors.New("this profile has no data directory")
	}
	return filepath.Join(m.dir, "media"), nil
}

// AcquireMedia holds the cache across both the download and the caller's
// use of the returned path. Clear never waits behind an active player.
func (m *Manager) AcquireMedia() func() {
	m.mediaUse.RLock()
	return m.mediaUse.RUnlock
}

// CachedMedia is what this device holds of the media it fetched: the copies that
// let a photo or a voice note open without asking Telegram again.
func (m *Manager) CachedMedia() (mediacache.Stats, error) {
	dir, err := m.mediaDir()
	if err != nil {
		return mediacache.Stats{}, err
	}
	return mediacache.Measure(dir)
}

// ClearCachedMedia removes those copies and reports the room it freed. Nothing
// in Telegram changes: a message that needs one fetches it again. A file the
// reader saved from a message is outside this directory and is not touched.
func (m *Manager) ClearCachedMedia() (mediacache.Stats, error) {
	if !m.mediaUse.TryLock() {
		return mediacache.Stats{}, errors.New("cached media is in use")
	}
	defer m.mediaUse.Unlock()
	dir, err := m.mediaDir()
	if err != nil {
		return mediacache.Stats{}, err
	}
	return mediacache.Clear(dir)
}
