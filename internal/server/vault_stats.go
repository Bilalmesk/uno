package server

import (
	"errors"
	"net/http"
	"strings"
)

// handleVaultIndexStats reads the selected account's local index on demand.
// It is not a history request and does not change the scan watermark.
func (s *Server) handleVaultIndexStats(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	peer := strings.TrimSpace(r.URL.Query().Get("peer"))
	if peer == "" {
		fail(w, http.StatusBadRequest, errors.New("peer is required"))
		return
	}
	stats, err := s.st.VaultIndexStatsOf(peer)
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not read the Vault index."))
		return
	}
	writeJSON(w, http.StatusOK, stats)
}
