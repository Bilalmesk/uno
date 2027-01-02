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
	"uno/internal/secret"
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
	series, scan, resumeAvailable, err := s.mgr.VaultCatalogue(peer)
	if errors.Is(err, tg.ErrVaultScanRetired) {
		fail(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	// The subtitle files this channel posted beside its episodes. They are sent
	// as their own list rather than folded into the series: a subtitle belongs to
	// one episode, and the page marks that episode so a person can see which ones
	// have one before downloading a season. An empty list is the honest answer
	// when no scan has found any, and the page says nothing rather than "0".
	subtitles, subErr := s.st.VaultSubtitles(peer)
	if subErr != nil {
		subtitles = nil
	}
	writeJSON(w, http.StatusOK, map[string]any{"series": series, "scan": scan,
		"resume_available": resumeAvailable, "subtitles": subtitles})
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
	scanned, state, resumeAvailable, err, statusErr := s.mgr.ScanChannelWithStatus(ctx, body.Peer, nil)
	// A retired request must not read or report a replacement account's
	// checkpoint, even if its original request budget expired at the same time.
	if errors.Is(err, tg.ErrVaultScanRetired) {
		fail(w, http.StatusConflict, err)
		return
	}
	if errors.Is(statusErr, tg.ErrVaultScanRetired) {
		fail(w, http.StatusConflict, statusErr)
		return
	}
	if statusErr != nil {
		fail(w, http.StatusInternalServerError, statusErr)
		return
	}
	if err != nil {
		// A scan that ran out of its own budget is not a failed scan. The pages
		// it read are committed with a cursor that says where to continue, so
		// the next press carries on instead of starting again. Answering 502
		// with the raw error showed a person a broken Vault for work that was
		// saved, and left them nothing to do about it.
		if vaultScanPaused(r, ctx, err, resumeAvailable) {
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

// vaultScanPaused reports whether a scan that stopped can be resumed where it
// stopped: the work up to that point is durable, and the person is still there
// to be told. A caller who navigated away gets no answer at all, and an error
// that is not this request's own deadline is a failure rather than a pause.
func vaultScanPaused(r *http.Request, ctx context.Context, err error, checkpoint bool) bool {
	if !checkpoint || r.Context().Err() != nil || errors.Is(err, tg.ErrVaultScanRetired) {
		return false
	}
	// Both the local budget and the actual error must say deadline. A store
	// write failure that happens at the same instant is still a failure, and
	// an upstream timeout before our budget expires is not our pause.
	if !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return false
	}
	return errors.Is(err, context.DeadlineExceeded) ||
		(err != nil && err.Error() == context.DeadlineExceeded.Error())
}

// handleVaultDownload queues one episode at one quality. It does not fetch
// anything: the queue worker does that, one file at a time, so the window is
// never waiting on a download.
// vaultDownloadDir is where this device saves a Vault download: the folder the
// person chose in Settings when they chose one, and the app's own downloads
// folder otherwise.
//
// It is the same choice the shell applies to a video saved from a chat, read from
// the file the shell writes, so a download does not land in one place from one
// button and somewhere else from another. The choice is the folder: background
// work cannot open a picker per file, so "always ask" does not change this.
func (s *Server) vaultDownloadDir() (string, error) {
	folder, ok := download.Folder(s.dir)
	if !ok {
		return filepath.Join(s.dir, "downloads"), nil
	}
	// A chosen folder that cannot be written to is a failure the person can fix,
	// not a reason to put the file somewhere else: the download says the folder
	// is gone rather than quietly landing in the app's own.
	if err := download.UsableFolder(folder); err != nil {
		return "", err
	}
	return folder, nil
}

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
	if body.Peer == "" || body.MsgID <= 0 || body.Variant == tg.ChatDocument {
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
	dir, err := s.vaultDownloadDir()
	if err != nil {
		fail(w, http.StatusConflict, err)
		return
	}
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
	if err != nil {
		// This read follows a write in the same request, and SQLite hands a
		// reader a busy error while another writer holds the database. One retry
		// turns that into an answer; past it the store really cannot be read, and
		// the reason belongs in the response rather than a sentence asking the
		// person to confirm Uno's own bookkeeping.
		dl, found, err = s.st.GetDownload(id)
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	if !found {
		// The row was written above and is gone now, so it was removed while this
		// request was in flight. That is an answer, not a failure: the download is
		// no longer in the queue and starting it again is the next step.
		fail(w, http.StatusConflict, errors.New("This download is no longer in the queue."))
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

// priorAttempt is what an earlier queue left for one media variant. It speaks
// only for the file it was queued for: the same document id and the same size.
type priorAttempt struct {
	FileID     int64
	Size       int64
	Offset     int64
	Done       bool
	Checkpoint bool
	// What the checkpoint itself says. A non-empty blob proves nothing on its
	// own: the document, the size and the prefix inside it are what say the
	// bytes belong to this file.
	CheckpointDocID  int64
	CheckpointSize   int64
	CheckpointPrefix int64
}

// speaksFor says this row is about exactly this episode's file.
func (p priorAttempt) speaksFor(e store.SeasonEpisode) bool {
	return e.FileID > 0 && e.Size > 0 && p.FileID == e.FileID && p.Size == e.Size
}

// reusableBytes is how much of a previous attempt can be credited to this
// episode, and it is deliberately strict. An offset is not proof of bytes on
// disk: the checkpoint is. A row that speaks for a different file, or that
// claims more than the file's own size, credits nothing - an estimate built on
// it would be a number the download could not keep.
func reusableBytes(prior priorAttempt, e store.SeasonEpisode) int64 {
	if !prior.speaksFor(e) {
		return 0
	}
	if prior.Done {
		return e.Size
	}
	// The checkpoint is the evidence, and it has to be the checkpoint of this
	// file: a valid-looking blob recorded for another document, or for another
	// size, credits nothing however non-empty it is.
	if !prior.Checkpoint || prior.CheckpointDocID != e.FileID || prior.CheckpointSize != e.Size {
		return 0
	}
	if prior.CheckpointPrefix <= 0 || prior.CheckpointPrefix > e.Size {
		return 0
	}
	return prior.CheckpointPrefix
}

// priorConflicts says the row exists but cannot be trusted for this file, which
// is a state the person is told about rather than a cost that is guessed: the
// worker revalidates the checkpoint before it reuses a byte, and may stop and
// ask for a decision instead.
func priorConflicts(prior priorAttempt, e store.SeasonEpisode) bool {
	if prior.FileID == 0 && prior.Size == 0 && prior.Offset == 0 && !prior.Done {
		return false // nothing was queued before
	}
	if !prior.speaksFor(e) {
		return true
	}
	if prior.Offset > e.Size {
		return true
	}
	if prior.Done {
		return false
	}
	// An offset with no checkpoint, or with a checkpoint recorded for another
	// file, is a claim that cannot be trusted for this one.
	return prior.Offset > 0 && (!prior.Checkpoint || prior.CheckpointDocID != e.FileID || prior.CheckpointSize != e.Size)
}

// priorSaysSaved reports a finished row for exactly this file.
func priorSaysSaved(prior priorAttempt, e store.SeasonEpisode) bool {
	return prior.Done && prior.speaksFor(e)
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
	// What a previous attempt left behind, and the evidence for it. A row only
	// speaks for the file it was queued for: the same peer, message and variant
	// at the same document id and size. Anything else is a different file, and
	// crediting its bytes to this one would price a season against progress that
	// cannot be reused.
	left := map[string]priorAttempt{}
	if queue, err := s.st.Downloads(); err == nil {
		for _, dl := range queue {
			key := dl.MediaID + "|" + dl.Variant
			left[key] = priorAttempt{FileID: dl.FileID, Size: dl.Size, Offset: dl.Offset,
				Done: dl.State == store.DownloadDone, Checkpoint: dl.HasCheckpoint,
				CheckpointDocID: dl.CheckpointDocID, CheckpointSize: dl.CheckpointSize,
				CheckpointPrefix: dl.CheckpointPrefix}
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
	for _, e := range episodes {
		if priorSaysSaved(left[MediaID(req.Peer, e.MsgID)+"|"+req.Quality], e) {
			saved[MediaID(req.Peer, e.MsgID)+"|"+req.Quality] = true
		}
	}
	planned := make([]bulkplan.Episode, 0, len(episodes))
	for _, e := range episodes {
		key := MediaID(req.Peer, e.MsgID) + "|" + req.Quality
		prior := left[key]
		planned = append(planned, bulkplan.Episode{MsgID: e.MsgID, Episode: e.Episode, EpisodeEnd: e.EpisodeEnd,
			Quality: e.Quality, Title: e.Title, Size: e.Size, FileID: e.FileID,
			Done: reusableBytes(prior, e), Conflict: priorConflicts(prior, e), Saved: saved[key]})
	}
	// A season queued from a list with an episode posted twice would fetch it
	// twice and charge for it twice. The copies collapse to one row, and the
	// number of them is reported so the person is not left guessing why the
	// season is shorter than the channel is.
	planned, duplicates := bulkplan.Collapse(planned)
	// The plan's rows line up with the collapsed list, so the queue step finds
	// each kept episode by the message id the plan kept rather than by a
	// position that collapsing has moved.
	byMsg := make(map[int]store.SeasonEpisode, len(episodes))
	for _, e := range episodes {
		byMsg[e.MsgID] = e
	}
	lines, toQueue, queuedBytes := bulkplan.Plan(planned,
		func(id string) bool { return saved[id+"|"+req.Quality] },
		func(msgID int) string { return MediaID(req.Peer, msgID) })
	partial := 0
	conflicts := 0
	// A choice is counted once per episode, not once per file: three uploads of
	// one episode are one episode waiting for a decision, and counting the files
	// would tell the person there are three episodes to choose between.
	choices := 0
	chosen := map[[2]int]bool{}
	for _, line := range lines {
		if line.Partial {
			partial++
		}
		if line.Conflict {
			conflicts++
		}
		if line.Choice {
			k := [2]int{line.Episode, line.EpisodeEnd}
			if !chosen[k] {
				chosen[k] = true
				choices++
			}
		}
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{
			"episodes": lines, "missing": missing, "to_queue": toQueue, "bytes": queuedBytes, "partial": partial,
			"duplicates": duplicates, "conflicts": conflicts, "choices": choices,
		})
		return
	}
	dir, err := s.vaultDownloadDir()
	if err != nil {
		fail(w, http.StatusConflict, err)
		return
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	for i := range lines {
		// A saved row is already here, an unavailable one cannot be fetched, and
		// a choice is the person's to make: none of them is queued by a season.
		if lines[i].Saved || lines[i].Unavailable || lines[i].Choice {
			continue
		}
		ep, ok := byMsg[lines[i].MsgID]
		if !ok {
			lines[i].Failed = true
			continue
		}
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
		// The queue keeps a checkpointed row rather than rebinding it, so the id
		// that comes back may be the row that was already there for another file.
		// Claiming that as a replacement would tell the person something was
		// queued when nothing was.
		row, ok, err := s.st.GetDownload(id)
		if err != nil || !ok {
			// The row the queue returned cannot be read back, so what is
			// actually queued is not known. Saying it queued would be a claim
			// with nothing behind it; the person is told it needs a look.
			lines[i].Conflict = true
			lines[i].Queued = 0
			continue
		}
		if row.FileID != ep.FileID || row.Size != ep.Size || row.MsgID != ep.MsgID {
			lines[i].Conflict = true
			lines[i].Queued = 0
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

// arabicTitle is the series' own Arabic name, so a Vault page read in Arabic
// reads in Arabic. It is an enrichment, not part of the match: a missing
// credential, a rate limit or a network that is not there leaves the title
// empty and the page falls back to the name it already has. Nothing about the
// match fails because a translation could not be fetched.
func (s *Server) arabicTitle(ctx context.Context, tmdbID int64, kind string) string {
	if tmdbID <= 0 || (kind != "tv" && kind != "movie") {
		return ""
	}
	s.tmdbMu.Lock()
	credential, configured, err := secret.Load(s.dir, tmdbSecret)
	s.tmdbMu.Unlock()
	if err != nil || !configured {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	names, err := s.tmdb.Details(ctx, string(credential), kind, tmdbID, "ar")
	if err != nil {
		return ""
	}
	if names.Local != "" {
		return names.Local
	}
	return names.Title
}

// handleVaultMatch records what a series really is. The parser's guess is not
// enough; this is the person's decision, and it is never recomputed.
func (s *Server) handleVaultMatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SeriesKey string `json:"series_key"`
		TMDbID    int64  `json:"tmdb_id"`
		IMDbID    string `json:"imdb_id"`
		Title     string `json:"title"`
		Kind      string `json:"kind"`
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
		Title: body.Title, LocalTitle: s.arabicTitle(r.Context(), body.TMDbID, body.Kind),
		MediaKind: body.Kind, Year: body.Year, Confirmed: true,
	}); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	match, _, _ := s.st.MatchOf(body.SeriesKey)
	writeJSON(w, http.StatusOK, map[string]any{"match": match})
}
