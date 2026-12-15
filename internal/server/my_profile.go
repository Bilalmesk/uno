package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"uno/internal/tg"
)

type ownProfileService interface {
	GetMyProfile(context.Context) (tg.MyProfile, error)
	SaveMyProfile(context.Context, tg.MyProfilePatch) (tg.MyProfile, error)
}

func (s *Server) handleMyProfile(w http.ResponseWriter, r *http.Request) {
	serveMyProfile(w, r, s.mgr)
}

func serveMyProfile(w http.ResponseWriter, r *http.Request, service ownProfileService) {
	// ServeMux also matches HEAD against the GET pattern. Only an explicit
	// PUT may reach the profile mutation, even if another method has a body.
	if r.Method != http.MethodGet && r.Method != http.MethodPut {
		w.Header().Set("Allow", "GET, PUT")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	timeout := 12 * time.Second
	if r.Method == http.MethodPut {
		timeout = 18 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	var profile tg.MyProfile
	var err error
	if r.Method == http.MethodGet {
		profile, err = service.GetMyProfile(ctx)
	} else {
		var patch tg.MyProfilePatch
		if !decodeOwnProfilePatch(w, r, &patch) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid profile changes.", "code": "invalid_profile"})
			return
		}
		profile, err = service.SaveMyProfile(ctx, patch)
	}
	if err == nil {
		writeJSON(w, http.StatusOK, profile)
		return
	}
	status, code := http.StatusBadGateway, "profile_unavailable"
	switch {
	case errors.Is(err, tg.ErrMyProfileNotConnected):
		status, code = http.StatusUnauthorized, "profile_not_connected"
	case errors.Is(err, tg.ErrMyProfileAccountChanged):
		status, code = http.StatusConflict, "profile_account_changed"
	case errors.Is(err, tg.ErrMyProfileInvalidName):
		status, code = http.StatusBadRequest, "profile_invalid_name"
	case errors.Is(err, tg.ErrMyProfileInvalidBio):
		status, code = http.StatusBadRequest, "profile_invalid_bio"
	case errors.Is(err, tg.ErrMyProfileUnconfirmed):
		status, code = http.StatusBadGateway, "profile_unconfirmed"
	}
	// Neither raw Telegram error text nor profile fields belong in diagnostics.
	writeJSON(w, status, map[string]string{"error": err.Error(), "code": code})
}

func decodeOwnProfilePatch(w http.ResponseWriter, r *http.Request, patch *tg.MyProfilePatch) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(patch); err != nil || patch.Empty() {
		return false
	}
	var trailing json.RawMessage
	if decoder.Decode(&trailing) != io.EOF {
		return false
	}
	id, err := strconv.ParseInt(patch.AccountID, 10, 64)
	return err == nil && id > 0 && strconv.FormatInt(id, 10) == patch.AccountID
}
