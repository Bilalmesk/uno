package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"uno/internal/download"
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
		Name    string `json:"name"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if body.Peer == "" || body.MsgID <= 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and msg_id are required"))
		return
	}
	// The browser's file ID is a JavaScript number and may have lost bits.
	// The account's index owns the exact identity; the worker verifies it live.
	fileID, size, err := s.st.VaultDocument(body.Peer, body.MsgID, body.Variant)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (fileID <= 0 || size <= 0)) {
		fail(w, http.StatusNotFound, errors.New("This Vault item is no longer indexed. Refresh the Vault and try again."))
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not read this Vault item. Try again."))
		return
	}
	dir := filepath.Join(s.dir, "downloads")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	name := download.SafeName(body.Name)
	if name == "" {
		name = fmt.Sprintf("%d", body.MsgID)
	}
	// The directory is the file's identity, so two posts with the same caption
	// are two files rather than two jobs writing one. The document id is the
	// identity when we have it: a message id changes when a channel re-posts.
	target := download.Path(dir, MediaID(body.Peer, body.MsgID), fileID, name, body.Variant)
	// CodeQL's path-injection barrier: SafeName already keeps the name to one
	// segment, so this states the invariant the code relies on before touching
	// the filesystem.
	if !strings.HasPrefix(target, dir+string(filepath.Separator)) {
		fail(w, http.StatusBadRequest, errors.New("This file name cannot be saved in the downloads folder."))
		return
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}

	id, err := s.st.EnqueueDownload(store.Download{
		MediaID:  MediaID(body.Peer, body.MsgID),
		Variant:  body.Variant,
		FileID:   fileID,
		PeerKey:  body.Peer,
		MsgID:    body.MsgID,
		Size:     size,
		FileName: name,
		Path:     target,
		Priority: 0,
	})
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	dl, found, err := s.st.GetDownload(id)
	if err != nil || !found {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not confirm this download. Try again."))
		return
	}
	if dl.FileID != fileID || dl.Size != size {
		fail(w, http.StatusConflict, errors.New("This post now points to a different file. Stop or remove the previous queue entry before starting a new download. Existing files are untouched."))
		return
	}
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
