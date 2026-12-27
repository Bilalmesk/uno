package store

import (
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// Download states. A download is a job for one media item at one size or
// quality variant, and these are the only states it can be in.
const (
	DownloadQueued   = "queued"
	DownloadRunning  = "running"
	DownloadPaused   = "paused"
	DownloadDone     = "done"
	DownloadFailed   = "failed"
	DownloadCanceled = "canceled"
)

// Download is one queued file.
//
// The key is the media item plus the variant, never the file name: the same
// episode at 1080p and at 720p are two downloads, and re-queueing the same one
// must not start a second copy. Offset is how many bytes are already on disk,
// so a restart resumes instead of starting over.
type Download struct {
	ID        int64  `json:"id"`
	MediaID   string `json:"media_id"`
	Variant   string `json:"variant"`
	FileID    int64  `json:"file_id"`
	PeerKey   string `json:"peer_key"`
	MsgID     int    `json:"msg_id"`
	Size      int64  `json:"size"`
	FileName  string `json:"file_name"`
	Path      string `json:"path"`
	State     string `json:"state"`
	Priority  int    `json:"priority"`
	Offset    int64  `json:"offset"`
	Attempts  int    `json:"attempts"`
	LastError string `json:"last_error"`
	RetryAt   int64  `json:"retry_at"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`

	VaultGeneration int64 `json:"-"` // exclusive running claim; manual retries may reset Attempts
	// HasCheckpoint says a durable checkpoint exists for this row: the evidence
	// that the offset is reusable bytes rather than a number left behind by an
	// earlier attempt at a different file.
	HasCheckpoint bool `json:"-"`
	// What the checkpoint itself recorded. A non-empty blob is not evidence:
	// the identity and the size inside it have to be the file being priced.
	CheckpointDocID  int64 `json:"-"`
	CheckpointSize   int64 `json:"-"`
	CheckpointPrefix int64 `json:"-"`
}

// EnqueueDownload puts one file in the queue, or updates the queued copy of it.
//
// Re-queueing something already finished keeps it finished: pressing download
// twice must not download the file twice. Re-queueing something failed puts it
// back in the queue with its offset intact, so it resumes. A different
// document must not rewrite a running/completed job or a verified partial.
func (s *Store) EnqueueDownload(d Download) (int64, error) {
	now := time.Now().Unix()
	if d.State == "" {
		d.State = DownloadQueued
	}
	_, err := s.db.Exec(`
INSERT INTO downloads (media_id, variant, file_id, peer_key, msg_id, size, file_name, path, state, priority, offset, attempts, last_error, retry_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(media_id, variant) DO UPDATE SET
  priority   = excluded.priority,
  path       = CASE WHEN downloads.path = '' THEN excluded.path ELSE downloads.path END,
  file_name  = CASE WHEN downloads.file_name = '' THEN excluded.file_name ELSE downloads.file_name END,
  file_id    = CASE WHEN excluded.file_id > 0 THEN excluded.file_id ELSE downloads.file_id END,
  size       = CASE WHEN excluded.size > 0 THEN excluded.size ELSE downloads.size END,
  state      = CASE WHEN downloads.state IN ('done', 'running') THEN downloads.state ELSE excluded.state END,
  attempts   = CASE WHEN downloads.state = 'failed' THEN 0 ELSE downloads.attempts END,
  retry_at   = 0,
  last_error = CASE WHEN downloads.state IN ('done', 'running') THEN downloads.last_error ELSE '' END,
  updated_at = excluded.updated_at
WHERE NOT ((downloads.state IN ('running', 'done') OR COALESCE(length(downloads.vault_checkpoint), 0) > 0)
  AND ((excluded.file_id > 0 AND downloads.file_id != excluded.file_id)
    OR (excluded.size > 0 AND downloads.size != excluded.size)))`,
		d.MediaID, d.Variant, d.FileID, d.PeerKey, d.MsgID, d.Size, d.FileName, d.Path, d.State, d.Priority, d.Offset, d.Attempts, d.LastError, d.RetryAt, now, now)
	if err != nil {
		return 0, fmt.Errorf("enqueue download: %w", err)
	}
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM downloads WHERE media_id = ? AND variant = ?`, d.MediaID, d.Variant).Scan(&id); err != nil {
		return 0, fmt.Errorf("enqueue download: %w", err)
	}
	return id, nil
}

// ClaimNextDownload hands out the next file to download: the highest priority
// that is ready now, oldest first within a priority. A failed download whose
// positive retry time has come counts as ready, which is how a retry needs no
// timer of its own. A zero retry time means the failure needs a manual retry.
//
// It marks the row running in the same statement that picks it, so two workers
// cannot claim the same file.
func (s *Store) ClaimNextDownload(now int64) (Download, bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return Download{}, false, err
	}
	defer tx.Rollback()

	var d Download
	err = tx.QueryRow(`
SELECT id, media_id, variant, file_id, peer_key, msg_id, size, file_name, path, state, priority, offset, attempts, last_error, retry_at, created_at, updated_at, vault_generation
FROM downloads
WHERE state = 'queued' OR (state = 'failed' AND retry_at > 0 AND retry_at <= ?)
ORDER BY priority DESC, id ASC
LIMIT 1`, now).Scan(&d.ID, &d.MediaID, &d.Variant, &d.FileID, &d.PeerKey, &d.MsgID, &d.Size, &d.FileName, &d.Path, &d.State, &d.Priority, &d.Offset, &d.Attempts, &d.LastError, &d.RetryAt, &d.CreatedAt, &d.UpdatedAt, &d.VaultGeneration)
	if errors.Is(err, sql.ErrNoRows) {
		return Download{}, false, nil
	}
	if err != nil {
		return Download{}, false, err
	}
	if _, err := tx.Exec(`UPDATE downloads SET state = ?, attempts = attempts + 1, vault_generation = vault_generation + 1, updated_at = ? WHERE id = ?`, DownloadRunning, now, d.ID); err != nil {
		return Download{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return Download{}, false, err
	}
	d.State = DownloadRunning
	d.Attempts++
	d.VaultGeneration++
	d.UpdatedAt = now
	return d, true, nil
}

// PauseDownload stops a file being picked up. A paused file is not ready work:
// only ResumeDownload puts it back, so a pause is a decision rather than a
// delay that expires on its own.
func (s *Store) PauseDownload(id int64) error {
	_, err := s.db.Exec(`UPDATE downloads SET state = ?, updated_at = ? WHERE id = ? AND state IN ('queued', 'running', 'failed')`,
		DownloadPaused, time.Now().Unix(), id)
	return err
}

// ResumeDownload puts a paused file back in the queue, keeping its parts.
func (s *Store) ResumeDownload(id int64) error {
	_, err := s.db.Exec(`UPDATE downloads SET state = ?, retry_at = 0, updated_at = ? WHERE id = ? AND state = ?`,
		DownloadQueued, time.Now().Unix(), id, DownloadPaused)
	return err
}

// SetDownloadProgress records how many bytes are on disk. It is called while a
// file downloads, so it touches nothing else.
func (s *Store) SetDownloadProgress(id, offset int64) error {
	_, err := s.db.Exec(`UPDATE downloads SET offset = ?, updated_at = ? WHERE id = ?`, offset, time.Now().Unix(), id)
	return err
}

// SetDownloadState moves a file to a new state. A failure carries the reason
// and the time it may be retried, so the queue can bring it back without a
// separate timer.
func (s *Store) SetDownloadState(id int64, state, lastError string, retryAt int64) error {
	_, err := s.db.Exec(`UPDATE downloads SET state = ?, last_error = ?, retry_at = ?, updated_at = ? WHERE id = ?`,
		state, lastError, retryAt, time.Now().Unix(), id)
	return err
}

// Downloads returns the queue, most important first.
func (s *Store) Downloads() ([]Download, error) {
	rows, err := s.db.Query(`
SELECT id, media_id, variant, file_id, peer_key, msg_id, size, file_name, path, state, priority, offset, attempts, last_error, retry_at, created_at, updated_at,
       COALESCE(length(vault_checkpoint), 0) > 0,
       COALESCE(json_extract(vault_checkpoint, '$.DocumentID'), 0),
       COALESCE(json_extract(vault_checkpoint, '$.Size'), 0),
       COALESCE(json_extract(vault_checkpoint, '$.Prefix'), 0)
FROM downloads ORDER BY priority DESC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Download
	for rows.Next() {
		var d Download
		if err := rows.Scan(&d.ID, &d.MediaID, &d.Variant, &d.FileID, &d.PeerKey, &d.MsgID, &d.Size, &d.FileName, &d.Path, &d.State, &d.Priority, &d.Offset, &d.Attempts, &d.LastError, &d.RetryAt, &d.CreatedAt, &d.UpdatedAt, &d.HasCheckpoint,
			&d.CheckpointDocID, &d.CheckpointSize, &d.CheckpointPrefix); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// GetDownload returns one download by id.
func (s *Store) GetDownload(id int64) (Download, bool, error) {
	var d Download
	err := s.db.QueryRow(`
SELECT id, media_id, variant, file_id, peer_key, msg_id, size, file_name, path, state, priority, offset, attempts, last_error, retry_at, created_at, updated_at
FROM downloads WHERE id = ?`, id).Scan(&d.ID, &d.MediaID, &d.Variant, &d.FileID, &d.PeerKey, &d.MsgID, &d.Size, &d.FileName, &d.Path, &d.State, &d.Priority, &d.Offset, &d.Attempts, &d.LastError, &d.RetryAt, &d.CreatedAt, &d.UpdatedAt)
	if err != nil {
		// Only "there is no such row" is an answer. A closed database or a broken
		// statement used to come back as the same false, which told the caller the
		// download does not exist and hid the reason it could not be read.
		if errors.Is(err, sql.ErrNoRows) {
			return Download{}, false, nil
		}
		return Download{}, false, fmt.Errorf("read download %d: %w", id, err)
	}
	return d, true, nil
}

// DeleteDownload removes one row, for "remove from the list".
func (s *Store) DeleteDownload(id int64) error {
	_, err := s.db.Exec(`DELETE FROM downloads WHERE id = ?`, id)
	return err
}

// RequeueRunning puts files that were running when the app died back in the
// queue. Without it a crash leaves them running for ever and they are never
// picked up again.
func (s *Store) RequeueRunning() (int, error) {
	res, err := s.db.Exec(`UPDATE downloads SET state = ?, updated_at = ? WHERE state = ?`, DownloadQueued, time.Now().Unix(), DownloadRunning)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// A file is fetched in parts, and which parts are already on disk is a bitmap,
// not a byte count. That distinction is the whole reason a resumed download can
// keep its parallelism: a byte count only says where a sequential reader had
// got to, so resuming from it means one stream. The bitmap says exactly which
// of the parts are done, so the workers pick up the holes.
//
// part_size is fixed when the file starts and is stored with it, because a
// different part size would make an old bitmap meaningless.

// SetDownloadParts records the part grid for a file: how big each part is and
// how many there are. Calling it again with the same numbers keeps the bitmap;
// calling it with different ones starts a fresh one.
func (s *Store) SetDownloadParts(id, partSize int64, total int) error {
	if partSize <= 0 || total <= 0 {
		return fmt.Errorf("set download parts: part size %d, total %d", partSize, total)
	}
	var haveSize int64
	var haveTotal int
	if err := s.db.QueryRow(`SELECT part_size, parts_total FROM downloads WHERE id = ?`, id).Scan(&haveSize, &haveTotal); err != nil {
		return fmt.Errorf("set download parts: %w", err)
	}
	if haveSize == partSize && haveTotal == total {
		return nil
	}
	bits := make([]byte, (total+7)/8)
	_, err := s.db.Exec(`UPDATE downloads SET part_size = ?, parts_total = ?, parts_done = ?, updated_at = ? WHERE id = ?`,
		partSize, total, bits, time.Now().Unix(), id)
	return err
}

// MarkDownloadPart records that one part is on disk. It reads and writes the
// bitmap inside one transaction, so two workers finishing at the same moment
// cannot lose each other's bit.
func (s *Store) MarkDownloadPart(id int64, index int) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var bits []byte
	var total int
	if err := tx.QueryRow(`SELECT parts_done, parts_total FROM downloads WHERE id = ?`, id).Scan(&bits, &total); err != nil {
		return fmt.Errorf("mark part: %w", err)
	}
	if index < 0 || index >= total {
		return fmt.Errorf("mark part: index %d of %d", index, total)
	}
	need := (total + 7) / 8
	if len(bits) < need {
		grown := make([]byte, need)
		copy(grown, bits)
		bits = grown
	}
	bits[index/8] |= 1 << (uint(index) % 8)
	if _, err := tx.Exec(`UPDATE downloads SET parts_done = ?, updated_at = ? WHERE id = ?`, bits, time.Now().Unix(), id); err != nil {
		return err
	}
	return tx.Commit()
}

// DownloadParts returns the part grid and which parts are done.
func (s *Store) DownloadParts(id int64) (partSize int64, total int, done []bool, err error) {
	var bits []byte
	err = s.db.QueryRow(`SELECT part_size, parts_total, parts_done FROM downloads WHERE id = ?`, id).Scan(&partSize, &total, &bits)
	if err != nil {
		return 0, 0, nil, fmt.Errorf("download parts: %w", err)
	}
	done = make([]bool, total)
	for i := 0; i < total; i++ {
		if i/8 < len(bits) {
			done[i] = bits[i/8]&(1<<(uint(i)%8)) != 0
		}
	}
	return partSize, total, done, nil
}

// BytesOnDisk is how much of a file the bitmap says is present.
func (s *Store) BytesOnDisk(id int64) (int64, error) {
	partSize, total, done, err := s.DownloadParts(id)
	if err != nil {
		return 0, err
	}
	var have int64
	for _, d := range done {
		if d {
			have += partSize
		}
	}
	if have > int64(total)*partSize {
		have = int64(total) * partSize
	}
	return have, nil
}
