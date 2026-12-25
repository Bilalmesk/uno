package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// DownloadCheckpoint binds one claimed Vault job's locally verified prefix to
// the exact media. The legacy progress/bitmap columns are not trusted for resume.
type DownloadCheckpoint struct {
	DocumentID int64
	Size       int64
	PartSize   int64
	Prefix     int64
	Digest     []byte
}

var (
	ErrDownloadCheckpoint = errors.New("unverifiable Vault download checkpoint")
	ErrDownloadRunStale   = errors.New("download claim is no longer running")
)

func (cp DownloadCheckpoint) Valid() bool {
	return cp.DocumentID > 0 && cp.Size > 0 && cp.PartSize > 0 &&
		cp.Prefix >= 0 && cp.Prefix <= cp.Size &&
		(cp.Prefix == cp.Size || cp.Prefix%cp.PartSize == 0) &&
		len(cp.Digest) == sha256.Size
}

func (s *Store) DownloadCheckpoint(dl Download) (DownloadCheckpoint, bool, error) {
	var raw []byte
	err := s.db.QueryRow(`SELECT vault_checkpoint FROM downloads
WHERE id = ? AND state = ? AND vault_generation = ? AND path = ?`, dl.ID, DownloadRunning, dl.VaultGeneration, dl.Path).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return DownloadCheckpoint{}, false, ErrDownloadRunStale
	}
	if err != nil || len(raw) == 0 {
		return DownloadCheckpoint{}, false, err
	}
	var cp DownloadCheckpoint
	if len(raw) > 512 || json.Unmarshal(raw, &cp) != nil || !cp.Valid() {
		return DownloadCheckpoint{}, false, ErrDownloadCheckpoint
	}
	return cp, true, nil
}

// SaveDownloadCheckpoint records verified progress and its proof atomically.
// Caller must flush and hash the exact contiguous bytes before invoking it.
func (s *Store) SaveDownloadCheckpoint(dl Download, cp DownloadCheckpoint) error {
	if !cp.Valid() {
		return ErrDownloadCheckpoint
	}
	raw, err := json.Marshal(cp)
	if err != nil {
		return err
	}
	res, err := s.db.Exec(`UPDATE downloads SET vault_checkpoint = ?, offset = ?, updated_at = ?
WHERE id = ? AND state = ? AND vault_generation = ? AND path = ?`, raw, cp.Prefix, time.Now().Unix(),
		dl.ID, DownloadRunning, dl.VaultGeneration, dl.Path)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrDownloadRunStale
	}
	return nil
}

// DownloadRunCurrent is used only before emitting active progress.
func (s *Store) DownloadRunCurrent(dl Download) bool {
	var one int
	err := s.db.QueryRow(`SELECT 1 FROM downloads WHERE id = ? AND state = ? AND vault_generation = ? AND path = ?`,
		dl.ID, DownloadRunning, dl.VaultGeneration, dl.Path).Scan(&one)
	return err == nil
}

// FinishDownloadRun lets only this running claim publish a final file or a
// terminal state. The row's writer lock also orders a Pause/Remove received
// concurrently. publish is local filesystem work only, never an RPC.
func (s *Store) FinishDownloadRun(dl Download, state, reason string, retryAt int64, publish func() error) (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE downloads SET state = ?, last_error = ?, retry_at = ?, updated_at = ?
WHERE id = ? AND state = ? AND vault_generation = ? AND path = ?`, state, reason, retryAt, time.Now().Unix(),
		dl.ID, DownloadRunning, dl.VaultGeneration, dl.Path)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil || n != 1 {
		return false, err
	}
	if publish != nil {
		if state != DownloadDone {
			return false, fmt.Errorf("only completed downloads can publish")
		}
		if err := publish(); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

// AbandonDownloadRun puts exactly one interrupted claim back in the queue. A
// stop and restart of the same profile bumps the scan epoch without wiping the
// rows, so a finishing callback is refused and the row would stay running with
// no worker left to record it. The conditional update is the whole
// authorization: it matches this claim's id, generation and path, so a Pause, a
// removal, or a newer claim wins the row and this changes nothing.
func (s *Store) AbandonDownloadRun(dl Download, reason string) (bool, error) {
	res, err := s.db.Exec(`UPDATE downloads SET state = ?, last_error = ?, retry_at = 0, updated_at = ?
WHERE id = ? AND state = ? AND vault_generation = ? AND path = ?`, DownloadQueued, reason, time.Now().Unix(),
		dl.ID, DownloadRunning, dl.VaultGeneration, dl.Path)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n == 1, nil
}
