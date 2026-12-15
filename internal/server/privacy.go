package server

import (
	"errors"
	"net/http"
	"strconv"

	"uno/internal/tg"
)

func (s *Server) handleReadTimePrivacy(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		privacy, err := s.mgr.GetReadTimePrivacy(r.Context())
		if err != nil {
			failReadTimePrivacy(w, err)
			return
		}
		writeJSON(w, http.StatusOK, privacy)
		return
	}

	var request struct {
		AccountID string `json:"account_id"`
		Hide      *bool  `json:"hide_read_time"`
	}
	if err := decode(r, &request); err != nil || request.Hide == nil {
		fail(w, http.StatusBadRequest, errors.New("provide the account and the exact read-time setting"))
		return
	}
	account, err := strconv.ParseInt(request.AccountID, 10, 64)
	if err != nil || account <= 0 {
		fail(w, http.StatusBadRequest, errors.New("the Telegram account is missing or invalid"))
		return
	}
	privacy, err := s.mgr.SetReadTimePrivacy(r.Context(), request.AccountID, *request.Hide)
	if err != nil {
		failReadTimePrivacy(w, err)
		return
	}
	writeJSON(w, http.StatusOK, privacy)
}

func failReadTimePrivacy(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, tg.ErrPrivacyNotConnected):
		fail(w, http.StatusUnauthorized, err)
	case errors.Is(err, tg.ErrPrivacyAccountChanged):
		fail(w, http.StatusConflict, err)
	default:
		fail(w, http.StatusBadGateway, err)
	}
}
