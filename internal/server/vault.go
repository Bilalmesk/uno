package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"uno/internal/store"
)

// The vault's read side and the two actions a person takes from it: scan a
// channel, and queue a download of one episode at one quality.
//
// None of this decides what a channel is: the scan records what the captions
// said, and a match the person confirms is written once and never recomputed.

// handleVault returns a channel's series, seasons, episodes and holes.
func (s *Server) handleVault(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	if peer == "" {
		fail(w, http.StatusBadRequest, errors.New("peer is required"))
		return
	}
	series, err := s.st.VaultSeriesOf(peer)
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	scan, err := s.st.ScanStateOf(peer)
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"series": series, "scan": scan})
}

// handleVaultScan reads a channel from its watermark. It runs in the request
// because the person asked for it and wants to see the count; the watermark
// means a second press only reads what is new.
func (s *Server) handleVaultScan(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Peer string `json:"peer"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if body.Peer == "" {
		fail(w, http.StatusBadRequest, errors.New("peer is required"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 240*time.Second)
	defer cancel()
	scanned, err := s.mgr.ScanChannel(ctx, body.Peer, nil)
	if err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	state, _ := s.st.ScanStateOf(body.Peer)
	writeJSON(w, http.StatusOK, map[string]any{"scanned": scanned, "scan": state})
}

// handleVaultDownload queues one episode at one quality. It does not fetch
// anything: the queue worker does that, one file at a time, so the window is
// never waiting on a download.
func (s *Server) handleVaultDownload(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Peer    string `json:"peer"`
		MsgID   int    `json:"msg_id"`
		Variant string `json:"variant"`
		Size    int64  `json:"size"`
		Name    string `json:"name"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if body.Peer == "" || body.MsgID == 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and msg_id are required"))
		return
	}
	dir := filepath.Join(s.dir, "downloads")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	name := safeFileName(body.Name)
	if name == "" {
		name = fmt.Sprintf("%d", body.MsgID)
	}
	variant := safeFileName(body.Variant)
	target := filepath.Join(dir, name+partSuffix(variant))

	id, err := s.st.EnqueueDownload(store.Download{
		MediaID:  MediaID(body.Peer, body.MsgID),
		Variant:  body.Variant,
		PeerKey:  body.Peer,
		MsgID:    body.MsgID,
		Size:     body.Size,
		FileName: name,
		Path:     target,
		Priority: 0,
	})
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	dl, _, _ := s.st.GetDownload(id)
	writeJSON(w, http.StatusOK, map[string]any{"download": dl})
}

// handleDownloads lists the queue so the window can draw it.
func (s *Server) handleDownloads(w http.ResponseWriter, r *http.Request) {
	all, err := s.st.Downloads()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"downloads": all})
}

// handleDownloadAction pauses or resumes one file. A paused file is not picked
// up again until it is resumed, which is why this exists rather than a flag the
// queue reads.
func (s *Server) handleDownloadAction(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID     int64  `json:"id"`
		Action string `json:"action"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if body.ID == 0 {
		fail(w, http.StatusBadRequest, errors.New("id is required"))
		return
	}
	var err error
	switch body.Action {
	case "pause":
		err = s.st.PauseDownload(body.ID)
	case "resume":
		err = s.st.ResumeDownload(body.ID)
	case "remove":
		err = s.st.DeleteDownload(body.ID)
	default:
		fail(w, http.StatusBadRequest, fmt.Errorf("unknown action %q", body.Action))
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	dl, ok, _ := s.st.GetDownload(body.ID)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{"removed": body.ID})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"download": dl})
}

// handleVaultMatch records what a series really is. The parser's guess is not
// enough; this is the person's decision, and it is never recomputed.
func (s *Server) handleVaultMatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SeriesKey string `json:"series_key"`
		TMDbID    int64  `json:"tmdb_id"`
		IMDbID    string `json:"imdb_id"`
		Title     string `json:"title"`
		Year      int    `json:"year"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if body.SeriesKey == "" {
		fail(w, http.StatusBadRequest, errors.New("series_key is required"))
		return
	}
	if err := s.st.SetMatch(store.VaultMatch{
		SeriesKey: body.SeriesKey, TMDbID: body.TMDbID, IMDbID: body.IMDbID,
		Title: body.Title, Year: body.Year, Confirmed: true,
	}); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	match, _, _ := s.st.MatchOf(body.SeriesKey)
	writeJSON(w, http.StatusOK, map[string]any{"match": match})
}

// partSuffix is what marks a file as still being written, so a half-downloaded
// episode is never mistaken for a finished one.
func partSuffix(variant string) string {
	if variant == "" {
		return ".part"
	}
	return "." + variant + ".part"
}

// safeFileName keeps a name that came from a caption out of the filesystem's
// syntax: no separators, no leading dots, nothing that resolves upwards.
func safeFileName(name string) string {
	name = strings.TrimSpace(name)
	name = strings.Map(func(r rune) rune {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|', 0:
			return '-'
		}
		return r
	}, name)
	name = strings.TrimLeft(name, ".- ")
	if len(name) > 120 {
		name = name[:120]
	}
	return name
}
