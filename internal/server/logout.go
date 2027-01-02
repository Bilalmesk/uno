package server

import (
	"context"
	"errors"
	"net/http"
	"time"

	"uno/internal/tg"
)

type accountLogout interface {
	Logout(context.Context) error
	RetryLogoutCleanup(context.Context) error
	Status() tg.Status
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	s.CancelStagedUploads()
	signOutAccount(w, r, s.mgr, func() {
		s.CancelStagedUploads()
		if s.stream != nil {
			s.stream.Invalidate()
		}
	})
}

func signOutAccount(w http.ResponseWriter, r *http.Request, account accountLogout, invalidateMedia func()) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if err := account.Logout(ctx); err != nil {
		fail(w, http.StatusBadGateway, errors.New("The sign-out did not finish, so this device is still signed in."))
		return
	}
	// Revoke media access after local sign-out even if Telegram was
	// unreachable or cached files could not all be removed.
	invalidateMedia()
	writeJSON(w, http.StatusOK, account.Status())
}

func (s *Server) handleLogoutCleanup(w http.ResponseWriter, r *http.Request) {
	retryAccountLogoutCleanup(w, r, s.mgr)
}

func retryAccountLogoutCleanup(w http.ResponseWriter, r *http.Request, account accountLogout) {
	if err := account.RetryLogoutCleanup(r.Context()); err != nil {
		fail(w, http.StatusConflict, tg.ErrLogoutCleanupUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, account.Status())
}
