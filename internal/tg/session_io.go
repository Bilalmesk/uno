package tg

import (
	"context"
	"sync"

	"uno/internal/secret"
)

// runSessionStorage prevents any externally invoked gotd pool call from
// rewriting or migrating a key after the owning run was canceled.
type runSessionStorage struct {
	run     context.Context
	io      *sync.Mutex
	storage *secret.SessionStorage
}

func (m *Manager) sessionStorage(run context.Context) *runSessionStorage {
	return &runSessionStorage{
		run: run, io: &m.sessionIO,
		storage: secret.NewSessionStorage(m.sessionPath, m.legacySessionPath),
	}
}

func (s *runSessionStorage) LoadSession(ctx context.Context) ([]byte, error) {
	s.io.Lock()
	defer s.io.Unlock()
	if err := s.run.Err(); err != nil {
		return nil, err
	}
	// Loading can migrate the legacy file into protected storage.
	return s.storage.LoadSession(ctx)
}

func (s *runSessionStorage) StoreSession(ctx context.Context, data []byte) error {
	s.io.Lock()
	defer s.io.Unlock()
	if err := s.run.Err(); err != nil {
		return err
	}
	return s.storage.StoreSession(ctx, data)
}
