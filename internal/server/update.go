package server

import (
	"errors"
	"net/http"
)

func (s *Server) handleLatestUpdate(w http.ResponseWriter, r *http.Request) {
	got, err := s.updates.Check(r.Context(), Version)
	if err != nil {
		fail(w, http.StatusBadGateway, errors.New("could not check for Uno updates"))
		return
	}
	writeJSON(w, http.StatusOK, got)
}

func (s *Server) handleInstalledRelease(w http.ResponseWriter, r *http.Request) {
	got, err := s.updates.Notes(r.Context(), Version)
	if err != nil {
		fail(w, http.StatusBadGateway, errors.New("could not load the release notes for this Uno version"))
		return
	}
	writeJSON(w, http.StatusOK, got)
}
