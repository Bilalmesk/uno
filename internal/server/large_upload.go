package server

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"uno/internal/diag"
	"uno/internal/store"
	"uno/internal/tg"
)

const (
	uploadChunk = 2 << 20
	stagePrefix = "uno-large-upload-"
)

// An account server holds at most one reviewed large file. The capability is
// not a path, can never change destination, consumes exactly one ordered
// stream and expires if the window goes away.
type uploadStages struct {
	mu        sync.Mutex
	revision  uint64
	preparing bool
	reading   atomic.Bool
	stage     *uploadStage
	// freed carries the wait for the one staging slot. A second file arriving
	// while the first is being prepared parks on it instead of being refused,
	// and it is closed and replaced whenever the slot comes free.
	freed chan struct{}
}

// freeSignalLocked is the channel a waiting upload parks on. It is created on
// first use because the zero uploadStages has no slot held yet.
func (stages *uploadStages) freeSignalLocked() chan struct{} {
	if stages.freed == nil {
		stages.freed = make(chan struct{})
	}
	return stages.freed
}

// notifyFreedLocked wakes everything waiting for the slot. Callers hold mu.
func (stages *uploadStages) notifyFreedLocked() {
	if stages.freed != nil {
		close(stages.freed)
		stages.freed = nil
	}
}

// admissionRevision pins the account revision before reading or waiting on a
// request. A slow request must not adopt a later account's staging revision.
func (stages *uploadStages) admissionRevision() uint64 {
	stages.mu.Lock()
	defer stages.mu.Unlock()
	return stages.revision
}

// acquireStage takes the one staging slot, waiting while another file holds
// it. An ordinary release lets waiters proceed, but retirement invalidates
// every admission from the old revision, including those still parked.
func (stages *uploadStages) acquireStage(ctx context.Context, revision uint64) error {
	for {
		stages.mu.Lock()
		if err := ctx.Err(); err != nil {
			stages.mu.Unlock()
			return err
		}
		if stages.revision != revision {
			stages.mu.Unlock()
			return tg.ErrLargeUploadChanged
		}
		if stages.stage != nil && stages.stage.sending == nil && !stages.stage.grant.Current() {
			stages.dropLocked()
		}
		if !stages.preparing && stages.stage == nil {
			stages.preparing = true
			stages.mu.Unlock()
			return nil
		}
		wait := stages.freeSignalLocked()
		stages.mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-wait:
		}
	}
}

// releaseStage gives the slot back and wakes whoever is waiting for it.
func (stages *uploadStages) releaseStage() {
	stages.mu.Lock()
	stages.preparing = false
	stages.notifyFreedLocked()
	stages.mu.Unlock()
}

type largeUploadAuthorization interface {
	Current() bool
	Send(context.Context, *os.File, string, string, string) (store.Message, error)
}

type uploadStage struct {
	id                        string
	file                      *os.File
	peer, name, mime, caption string
	size, written             int64
	grant                     largeUploadAuthorization
	timer                     *time.Timer
	sending                   context.CancelFunc
}

type beginLargeUpload struct {
	Peer    string `json:"peer"`
	Name    string `json:"name"`
	Mime    string `json:"mime"`
	Caption string `json:"caption"`
	Size    int64  `json:"size"`
}

func largeUploadReply(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"code": code, "error": message, "not_sent": true})
}

func rejectLargeAuthorization(w http.ResponseWriter, err error) {
	var limit *tg.UploadSizeLimit
	switch {
	case errors.As(err, &limit):
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
			"code": "upload_size_limit", "error": err.Error(), "not_sent": true, "limit_bytes": limit.Bytes,
		})
	case errors.Is(err, tg.ErrLargeUploadUnverified):
		largeUploadReply(w, http.StatusBadGateway, "upload_limit_unverified", err.Error())
	case errors.Is(err, tg.ErrLargeUploadChanged):
		largeUploadReply(w, http.StatusConflict, "upload_stage_expired", err.Error())
	default:
		failUpload(w, err)
	}
}

func decodeLargeUpload(w http.ResponseWriter, r *http.Request, max int64, value any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, max)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(value); err != nil {
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Uno could not read this attachment request.")
		return false
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Uno could not read this attachment request.")
		return false
	}
	return true
}

func (stages *uploadStages) dropLocked() {
	stage := stages.stage
	stages.stage = nil
	if stage == nil {
		return
	}
	if stage.timer != nil {
		stage.timer.Stop()
	}
	if stage.file != nil {
		_ = stage.file.Close()
	}
	stages.notifyFreedLocked()
}

// CancelStagedUploads is called during account switch, sign-out and shutdown.
// Waiters on a real Telegram request receive cancellation but keep their
// file until they return, so cleanup also works on Windows.
func (s *Server) CancelStagedUploads() {
	s.uploadStages.cancel()
}

func (stages *uploadStages) cancel() {
	stages.mu.Lock()
	defer stages.mu.Unlock()
	stages.revision++
	// A retired waiter must wake even if the preparing or sending holder
	// cannot release its slot yet. Its revision check, not the slot, decides
	// whether it may proceed.
	stages.notifyFreedLocked()
	if stages.stage != nil && stages.stage.sending != nil {
		stages.stage.sending()
	} else {
		stages.dropLocked()
	}
}

func (s *Server) handleLargeUploadBegin(w http.ResponseWriter, r *http.Request) {
	startLargeUpload(w, r, s.dir, &s.uploadStages, func(ctx context.Context, peer string, size int64) (largeUploadAuthorization, error) {
		return s.mgr.AuthorizeLargeUpload(ctx, peer, size)
	})
}

func startLargeUpload(w http.ResponseWriter, r *http.Request, dir string, stages *uploadStages,
	authorize func(context.Context, string, int64) (largeUploadAuthorization, error)) {
	revision := stages.admissionRevision()
	var req beginLargeUpload
	if !decodeLargeUpload(w, r, 16<<10, &req) {
		return
	}
	if req.Size > tg.MaxLargeUploadSize {
		rejectLargeAuthorization(w, &tg.UploadSizeLimit{Bytes: tg.MaxLargeUploadSize})
		return
	}
	if req.Size <= tg.SingleRequestUploadLimit || len(req.Peer) > 64 || req.Peer == "" || req.Name == "" ||
		len(req.Name) > 1024 || strings.ContainsAny(req.Name, "\x00/\\") || len(req.Mime) > 128 ||
		strings.ContainsAny(req.Mime, "\r\n\x00") || len(req.Caption) > 8192 {
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Select the attachment again.")
		return
	}
	if req.Mime == "" {
		req.Mime = "application/octet-stream"
	}

	if err := stages.acquireStage(r.Context(), revision); err != nil {
		if errors.Is(err, tg.ErrLargeUploadChanged) {
			rejectLargeAuthorization(w, err)
		}
		// A cancelled request has nobody left to answer. A retired request
		// cannot acquire a slot, obtain a grant or allocate an attachment.
		return
	}
	defer stages.releaseStage()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	grant, err := authorize(ctx, req.Peer, req.Size)
	if err != nil {
		rejectLargeAuthorization(w, err)
		return
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		largeUploadReply(w, http.StatusInternalServerError, "upload_stage_disk", "Uno could not prepare the attachment.")
		return
	}

	stages.mu.Lock()
	defer stages.mu.Unlock()
	if ctx.Err() != nil || stages.revision != revision || !grant.Current() {
		rejectLargeAuthorization(w, tg.ErrLargeUploadChanged)
		return
	}
	if stages.stage != nil {
		largeUploadReply(w, http.StatusServiceUnavailable, "upload_busy", "Another large attachment is already being prepared.")
		return
	}
	tmp := filepath.Join(dir, "tmp")
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		largeUploadReply(w, http.StatusInternalServerError, "upload_stage_disk", "Uno could not prepare the attachment on this device.")
		return
	}
	f, err := openPrivateUploadStage(tmp)
	if err != nil {
		largeUploadReply(w, http.StatusInternalServerError, "upload_stage_disk", "Uno could not prepare the attachment on this device.")
		return
	}
	stage := &uploadStage{id: hex.EncodeToString(random[:]), file: f, size: req.Size,
		peer: req.Peer, name: req.Name, mime: req.Mime, caption: req.Caption, grant: grant}
	stages.stage = stage
	stage.timer = time.AfterFunc(time.Hour, func() { stages.expire(stage) })
	writeJSON(w, http.StatusOK, map[string]any{"id": stage.id, "chunk_bytes": uploadChunk})
}

func (stages *uploadStages) expire(stage *uploadStage) {
	stages.mu.Lock()
	defer stages.mu.Unlock()
	if stages.stage == stage && stage.sending == nil {
		stages.dropLocked()
	}
}

func (s *Server) handleLargeUploadChunk(w http.ResponseWriter, r *http.Request) {
	appendLargeUpload(w, r, &s.uploadStages)
}

func appendLargeUpload(w http.ResponseWriter, r *http.Request, stages *uploadStages) {
	if !stages.reading.CompareAndSwap(false, true) {
		largeUploadReply(w, http.StatusServiceUnavailable, "upload_busy", "Uno is still receiving the previous attachment part.")
		return
	}
	defer stages.reading.Store(false)
	var req struct {
		ID     string `json:"id"`
		Offset *int64 `json:"offset"`
		Data   string `json:"data_b64"`
	}
	if !decodeLargeUpload(w, r, int64(base64.StdEncoding.EncodedLen(uploadChunk)+4096), &req) {
		return
	}
	if req.Offset == nil || len(req.Data) == 0 || len(req.Data) > base64.StdEncoding.EncodedLen(uploadChunk) {
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Uno could not read this attachment part.")
		return
	}
	part, err := base64.StdEncoding.Strict().DecodeString(req.Data)
	if err != nil || len(part) == 0 || len(part) > uploadChunk {
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Uno could not read this attachment part.")
		return
	}
	stages.mu.Lock()
	defer stages.mu.Unlock()
	stage := stages.stage
	if stage == nil || req.ID != stage.id || stage.sending != nil {
		rejectLargeAuthorization(w, tg.ErrLargeUploadChanged)
		return
	}
	if r.Context().Err() != nil || !stage.grant.Current() {
		stages.dropLocked()
		rejectLargeAuthorization(w, tg.ErrLargeUploadChanged)
		return
	}
	expected := min(int64(uploadChunk), stage.size-stage.written)
	if *req.Offset != stage.written || int64(len(part)) != expected {
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Uno received an unexpected attachment part.")
		return
	}
	if n, err := stage.file.Write(part); err != nil || n != len(part) {
		stages.dropLocked()
		largeUploadReply(w, http.StatusInternalServerError, "upload_stage_disk", "Uno could not finish preparing this attachment. Check free space.")
		return
	}
	stage.written += int64(len(part))
	writeJSON(w, http.StatusOK, map[string]int64{"received": stage.written})
}

func (s *Server) handleLargeUploadCancel(w http.ResponseWriter, r *http.Request) {
	cancelLargeUpload(w, r, &s.uploadStages)
}

func cancelLargeUpload(w http.ResponseWriter, r *http.Request, stages *uploadStages) {
	var req struct {
		ID string `json:"id"`
	}
	if !decodeLargeUpload(w, r, 1024, &req) {
		return
	}
	stages.mu.Lock()
	defer stages.mu.Unlock()
	if stage := stages.stage; stage != nil && stage.id == req.ID {
		if stage.sending != nil {
			// A final submit can still finish. Do not claim it was discarded.
			writeJSON(w, http.StatusOK, map[string]bool{"ok": false, "in_progress": true})
			return
		}
		stages.dropLocked()
	}
	// A retry for a stage already gone is harmless; it never touches a
	// different opaque token from the same profile.
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleLargeUploadSend(w http.ResponseWriter, r *http.Request) {
	started, generation := time.Now(), s.mgr.SupportGeneration()
	sendLargeUpload(w, r, &s.uploadStages, func(peer, mime string, size int64, err error) {
		s.mgr.RecordSupport(generation, diag.SupportUpload, peer, size, time.Since(started), err)
		if err == nil {
			diag.Clear(diag.OpUpload)
		} else {
			s.recordUploadFailure(r, peer, size, mime, err)
		}
	})
}

func sendLargeUpload(w http.ResponseWriter, r *http.Request, stages *uploadStages,
	record func(string, string, int64, error)) {
	var req struct {
		ID string `json:"id"`
	}
	if !decodeLargeUpload(w, r, 1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Hour)
	defer cancel()
	stages.mu.Lock()
	stage := stages.stage
	if stage == nil || stage.id != req.ID || stage.sending != nil {
		// A repeated final request may refer to a send that is already
		// running (or completed). It must not imply proven non-delivery, and
		// the two cases are different facts: one is still running, and the
		// other has left the queue and may already be in the chat.
		sending := stage != nil && stage.id == req.ID && stage.sending != nil
		stages.mu.Unlock()
		if sending {
			writeJSON(w, http.StatusConflict, map[string]string{
				"code": "upload_stage_unconfirmed", "error": "The upload is still sending. It will appear in the chat when it finishes.",
			})
			return
		}
		writeJSON(w, http.StatusConflict, map[string]string{
			"code": "upload_stage_gone", "error": "This file may already be in the chat; Uno is not sending it again.",
		})
		return
	}
	if ctx.Err() != nil || !stage.grant.Current() {
		stages.dropLocked()
		stages.mu.Unlock()
		rejectLargeAuthorization(w, tg.ErrLargeUploadChanged)
		return
	}
	if stage.written != stage.size {
		stages.mu.Unlock()
		largeUploadReply(w, http.StatusBadRequest, "upload_stage_invalid", "Uno did not receive the whole attachment.")
		return
	}
	_, err := stage.file.Seek(0, io.SeekStart)
	if err != nil {
		stages.dropLocked()
		stages.mu.Unlock()
		largeUploadReply(w, http.StatusInternalServerError, "upload_stage_disk", "Uno could not finish preparing the attachment.")
		return
	}
	stage.timer.Stop()
	stage.sending = cancel
	stages.mu.Unlock()
	defer func() {
		stages.mu.Lock()
		defer stages.mu.Unlock()
		if stages.stage == stage {
			stages.dropLocked()
		}
	}()
	msg, err := stage.grant.Send(ctx, stage.file, stage.name, stage.mime, stage.caption)
	record(stage.peer, stage.mime, stage.size, err)
	if err != nil {
		rejectLargeAuthorization(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": msg})
}
