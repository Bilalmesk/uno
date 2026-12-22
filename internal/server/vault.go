package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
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

// A whole season at one quality, which the Vault only allowed one episode at a
// time. GET answers what it would cost and what is not there; POST queues the
// episodes that are not saved yet. Nothing starts on GET, and a POST never
// resets a download that is already part-done: EnqueueDownload keeps what it
// finds, so pressing it twice costs nothing.
type bulkSeason struct {
	Peer    string `json:"peer"`
	Series  string `json:"series"`
	Season  int    `json:"season"`
	Quality string `json:"quality"`
}

func (s *Server) handleVaultBulk(w http.ResponseWriter, r *http.Request) {
	var req bulkSeason
	if r.Method == http.MethodGet {
		q := r.URL.Query()
		req = bulkSeason{Peer: q.Get("peer"), Series: q.Get("series"), Quality: q.Get("quality")}
		if season, err := strconv.Atoi(q.Get("season")); err == nil {
			req.Season = season
		}
	} else if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if req.Peer == "" || req.Series == "" || req.Season < 0 || req.Season > 999 || req.Quality == "" {
		fail(w, http.StatusBadRequest, errors.New("peer, series, season and quality are required"))
		return
	}
	episodes, err := s.st.SeasonEpisodes(req.Peer, req.Series, req.Season, req.Quality)
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not read this season. Try again."))
		return
	}
	if len(episodes) == 0 {
		fail(w, http.StatusNotFound, errors.New("No episodes of this season are indexed at that quality. Refresh the Vault and try again."))
		return
	}
	saved := map[string]bool{}
	if queue, err := s.st.Downloads(); err == nil {
		for _, dl := range queue {
			if dl.State == store.DownloadDone {
				saved[dl.MediaID+"|"+dl.Variant] = true
			}
		}
	}
	gaps, err := s.st.MissingEpisodes(req.Peer, req.Series)
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("Uno could not read this season. Try again."))
		return
	}
	missing := []int{}
	for _, gap := range gaps {
		if gap.Season == req.Season {
			missing = gap.Missing
		}
	}
	type bulkLine struct {
		MsgID   int    `json:"msg_id"`
		Episode int    `json:"episode"`
		Quality string `json:"quality"`
		Size    int64  `json:"size"`
		Title   string `json:"title"`
		Saved   bool   `json:"saved"`
		Queued  int64  `json:"queued_id,omitempty"`
	}
	lines := make([]bulkLine, 0, len(episodes))
	var toQueue, queuedBytes int64
	for _, e := range episodes {
		line := bulkLine{MsgID: e.MsgID, Episode: e.Episode, Quality: e.Quality, Size: e.Size, Title: e.Title}
		line.Saved = saved[MediaID(req.Peer, e.MsgID)+"|"+req.Quality]
		if !line.Saved {
			toQueue++
			queuedBytes += e.Size
		}
		lines = append(lines, line)
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{
			"episodes": lines, "missing": missing, "to_queue": toQueue, "bytes": queuedBytes,
		})
		return
	}
	dir := filepath.Join(s.dir, "downloads")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	for i := range lines {
		if lines[i].Saved {
			continue
		}
		ep := episodes[i]
		if ep.FileID <= 0 || ep.Size <= 0 {
			continue
		}
		name := download.SafeName(ep.Title)
		if name == "" {
			name = fmt.Sprintf("%d", ep.MsgID)
		}
		target := download.Path(dir, MediaID(req.Peer, ep.MsgID), ep.FileID, name, req.Quality)
		if !strings.HasPrefix(target, dir+string(filepath.Separator)) {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			continue
		}
		id, err := s.st.EnqueueDownload(store.Download{
			MediaID: MediaID(req.Peer, ep.MsgID), Variant: req.Quality, FileID: ep.FileID,
			PeerKey: req.Peer, MsgID: ep.MsgID, Size: ep.Size, FileName: name, Path: target,
		})
		if err == nil {
			lines[i].Queued = id
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"episodes": lines, "missing": missing, "queued": toQueue, "bytes": queuedBytes})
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
