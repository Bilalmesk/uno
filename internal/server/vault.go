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

	"uno/internal/bulkplan"
	"uno/internal/download"
	"uno/internal/store"
	"uno/internal/tg"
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
	scanned, err := s.vaultScanNow(ctx, body.Peer)
	state, _ := s.st.ScanStateOf(body.Peer)
	if err != nil {
		// A scan that ran out of its own budget is not a failed scan. The pages
		// it read are committed with a cursor that says where to continue, so
		// the next press carries on instead of starting again. Answering 502
		// with the raw error showed a person a broken Vault for work that was
		// saved, and left them nothing to do about it.
		hasCheckpoint := s.mgr != nil && s.mgr.HasScanCheckpoint(body.Peer)
		if vaultScanPaused(r, ctx, err, hasCheckpoint) {
			writeJSON(w, http.StatusOK, map[string]any{
				"scanned": scanned, "scan": state, "paused": true, "reason": "deadline",
			})
			return
		}
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"scanned": scanned, "scan": state})
}

// vaultScanNow reads a channel from its watermark, reporting each page as it
// lands so the window can show the scan moving instead of a still line for two
// minutes. The request still runs to the end: this is a report, not a job.
func (s *Server) vaultScanNow(ctx context.Context, peer string) (int, error) {
	if s.vaultScan != nil {
		return s.vaultScan(ctx, peer, s.vaultProgress(peer))
	}
	if s.mgr == nil {
		return 0, errors.New("not connected to Telegram yet, try again in a moment")
	}
	return s.mgr.ScanChannel(ctx, peer, s.vaultProgress(peer))
}

// vaultProgress publishes one event per page. The smallest shape the page can
// use: how much has been read, and whether pressing again would continue from a
// saved place rather than starting over.
func (s *Server) vaultProgress(peer string) func(int) {
	if s.hub == nil {
		return nil
	}
	return func(scanned int) {
		resumable := s.mgr != nil && s.mgr.HasScanCheckpoint(peer)
		s.hub.Publish(tg.Event{Type: "vault_scan", Data: map[string]any{
			"peer": peer, "scanned": scanned, "resumable": resumable,
		}})
	}
}

// vaultScanPaused reports whether a scan that stopped can be resumed where it
// stopped: the work up to that point is durable, and the person is still there
// to be told. A caller who navigated away gets no answer at all, and an error
// that is not this request's own deadline is a failure rather than a pause.
func vaultScanPaused(r *http.Request, ctx context.Context, err error, checkpoint bool) bool {
	if !checkpoint || r.Context().Err() != nil {
		return false
	}
	return errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded)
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
	planned := make([]bulkplan.Episode, 0, len(episodes))
	for _, e := range episodes {
		planned = append(planned, bulkplan.Episode{MsgID: e.MsgID, Episode: e.Episode, Quality: e.Quality, Title: e.Title, Size: e.Size, FileID: e.FileID})
	}
	lines, toQueue, queuedBytes := bulkplan.Plan(planned,
		func(id string) bool { return saved[id+"|"+req.Quality] },
		func(msgID int) string { return MediaID(req.Peer, msgID) })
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
		if lines[i].Saved || lines[i].Unavailable {
			continue
		}
		ep := episodes[i]
		name := download.SafeName(ep.Title)
		if name == "" {
			name = fmt.Sprintf("%d", ep.MsgID)
		}
		target := download.Path(dir, MediaID(req.Peer, ep.MsgID), ep.FileID, name, req.Quality)
		if !strings.HasPrefix(target, dir+string(filepath.Separator)) {
			lines[i].Failed = true
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			lines[i].Failed = true
			continue
		}
		id, err := s.st.EnqueueDownload(store.Download{
			MediaID: MediaID(req.Peer, ep.MsgID), Variant: req.Quality, FileID: ep.FileID,
			PeerKey: req.Peer, MsgID: ep.MsgID, Size: ep.Size, FileName: name, Path: target,
		})
		if err != nil {
			lines[i].Failed = true
			continue
		}
		lines[i].Queued = id
	}
	summary := bulkplan.Summarise(lines)
	writeJSON(w, http.StatusOK, map[string]any{
		"episodes": lines, "missing": missing, "queued": summary.Queued,
		"bytes": summary.Bytes, "failed": summary.Failed, "unavailable": summary.Unavailable,
	})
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
