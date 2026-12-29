package server

import (
	"errors"
	"net/http"
)

// handleVaultChannels answers what every channel in this account holds, so the
// Vault can be read across channels instead of one open chat at a time.
//
// It is the same local read as the per-channel summary and takes no peer: the
// account is the scope, and the store behind this server belongs to one account
// at a time. Nothing here scans or changes a watermark.
func (s *Server) handleVaultChannels(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	channels, err := s.st.VaultChannels()
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not read the Vault channels."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"channels": channels})
}
