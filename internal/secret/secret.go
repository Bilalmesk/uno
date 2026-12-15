// Package secret keeps the credentials Uno needs for Telegram out of plain
// config: the API hash and the MTProto session are stored as one encrypted
// blob each, using the platform's user-bound key store where there is one.
package secret

import (
	"context"
	"os"
	"path/filepath"

	"github.com/gotd/td/session"
)

// entropyValue is mixed into the protection so Uno's blobs are not interchangeable
// with another program's. It is a constant in this binary, so it is not a secret
// and it does not stop another program running as the same user from unprotecting
// them: the platform's user-bound key is what does that.
var entropyValue = []byte("uno.credentials.v1")

// Save writes data to name inside dir, encrypted.
func Save(dir, name string, data []byte) error {
	enc, err := protect(data)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, name)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, enc, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// Load reads and decrypts name inside dir. It reports false when the file does
// not exist yet.
func Load(dir, name string) ([]byte, bool, error) {
	raw, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, false, nil
		}
		return nil, false, err
	}
	plain, err := unprotect(raw)
	if err != nil {
		return nil, true, err
	}
	return plain, true, nil
}

// Remove deletes a stored secret, ignoring a missing file.
func Remove(dir, name string) error {
	err := os.Remove(filepath.Join(dir, name))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

// SessionStorage keeps the Telegram session encrypted on disk and implements
// the storage interface the MTProto client expects.
type SessionStorage struct {
	Path string
	// legacy is a plaintext session file from an earlier build; it is migrated
	// on first load and then deleted.
	legacy string
}

// NewSessionStorage returns storage for a session file. A plaintext session
// left by an earlier build is encrypted and removed the first time it is read.
func NewSessionStorage(path, legacyPath string) *SessionStorage {
	return &SessionStorage{Path: path, legacy: legacyPath}
}

// LoadSession implements the storage interface the MTProto client expects.
func (s *SessionStorage) LoadSession(ctx context.Context) ([]byte, error) {
	raw, err := os.ReadFile(s.Path)
	if err == nil {
		return unprotect(raw)
	}
	if !os.IsNotExist(err) {
		return nil, err
	}
	if s.legacy != "" {
		if old, legacyErr := os.ReadFile(s.legacy); legacyErr == nil {
			if storeErr := s.StoreSession(ctx, old); storeErr == nil {
				_ = os.Remove(s.legacy)
			}
			return old, nil
		}
	}
	return nil, session.ErrNotFound
}

// StoreSession implements the storage interface the MTProto client expects.
func (s *SessionStorage) StoreSession(ctx context.Context, data []byte) error {
	enc, err := protect(data)
	if err != nil {
		return err
	}
	tmp := s.Path + ".tmp"
	if err := os.WriteFile(tmp, enc, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.Path)
}
