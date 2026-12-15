package server

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"uno/internal/catalog/tmdb"
	"uno/internal/secret"
)

const tmdbSecret = "tmdb-credential.bin"

func (s *Server) handleTMDBSettings(w http.ResponseWriter, r *http.Request) {
	s.tmdbMu.Lock()
	defer s.tmdbMu.Unlock()
	switch r.Method {
	case http.MethodGet:
		_, configured, err := secret.Load(s.dir, tmdbSecret)
		if err != nil {
			fail(w, 500, errors.New("The saved TMDB credential could not be read. You can replace or remove it."))
			return
		}
		writeJSON(w, 200, map[string]bool{"configured": configured})
	case http.MethodPut:
		var body struct {
			Credential string `json:"credential"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 4096)
		if decode(r, &body) != nil {
			fail(w, 400, errors.New("Enter a TMDB credential."))
			return
		}
		value := strings.TrimSpace(body.Credential)
		if !tmdb.ValidCredential(value) {
			fail(w, 400, errors.New("Enter a TMDB v3 API key or API Read Access Token."))
			return
		}
		if secret.Save(s.dir, tmdbSecret, []byte(value)) != nil {
			fail(w, 500, errors.New("Could not save the TMDB credential."))
			return
		}
		writeJSON(w, 200, map[string]bool{"configured": true})
	case http.MethodDelete:
		if secret.Remove(s.dir, tmdbSecret) != nil {
			fail(w, 500, errors.New("Could not remove the TMDB credential."))
			return
		}
		writeJSON(w, 200, map[string]bool{"configured": false})
	}
}

func (s *Server) handleTMDBSearch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Query    string `json:"query"`
		Kind     string `json:"kind"`
		Language string `json:"language"`
		Year     int    `json:"year"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if decode(r, &body) != nil || strings.TrimSpace(body.Query) == "" || utf8.RuneCountInString(body.Query) > 150 ||
		(body.Kind != "tv" && body.Kind != "movie") || (body.Year != 0 && (body.Year < 1000 || body.Year > 9999)) {
		fail(w, 400, errors.New("Enter a title of up to 150 characters and select TV or Film."))
		return
	}
	s.tmdbMu.Lock()
	credential, configured, err := secret.Load(s.dir, tmdbSecret)
	s.tmdbMu.Unlock()
	if err != nil {
		fail(w, 500, errors.New("The saved TMDB credential could not be read."))
		return
	}
	if !configured {
		fail(w, 409, errors.New("Add an optional TMDB credential in Settings first."))
		return
	}
	results, err := s.tmdb.Search(r.Context(), string(credential), body.Kind, body.Query, body.Language, body.Year)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tmdb.ErrRateLimit) {
			status = http.StatusTooManyRequests
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, 200, map[string]any{"results": results})
}
