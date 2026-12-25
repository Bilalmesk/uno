package store

import (
	"database/sql"
	"errors"
	"time"
)

// A removal is recorded against the exact message id Telegram gave the send, and
// nothing else. A text-and-time guess was tried and dropped: two sends in the
// same chat with the same text a second apart are both eligible for it, so a
// first match can hide the message the reader kept and let the one they removed
// come back. A message that reappears is a bug the reader can see; a message
// hidden that they never deleted is data loss they cannot see at all, so this
// table never suppresses a message without its own identity.

// RecordStandInRemoval remembers that the reader removed, on this device, a
// message this machine wrote before Telegram gave it an id.
//
// realID is the id Telegram reported for the send, or 0 when it has not been
// reported yet. A record with 0 suppresses nothing: it is there so that the id
// arriving later can be written into it (UpgradeStandInRemoval). If the id never
// arrives, the copy is stored when it comes and the message reappears, which is
// the trade this makes on purpose.
func (s *Store) RecordStandInRemoval(peerKey, text string, ts int64, realID int) error {
	// The id is part of the key, so two sends of the same text in the same second
	// are two rows rather than one overwriting the other: the second removal must
	// not erase an id the first already had. Only the id-less record shares a key
	// with another id-less one, which is all it can do - without ids there is
	// nothing to tell them apart.
	//
	// OR IGNORE covers the one case the conflict target does not: the same id
	// recorded against a different text or time - a second removal of a send
	// whose text was edited between them. The removal is already recorded, so
	// this is a no-op, and it must never turn into a failed delete: a delete that
	// fails is the failure this whole path exists to remove.
	return recordStandInRemoval(s.db, peerKey, text, ts, realID)
}

type standInRemovalExec interface {
	Exec(string, ...any) (sql.Result, error)
}

func recordStandInRemoval(db standInRemovalExec, peerKey, text string, ts int64, realID int) error {
	_, err := db.Exec(`INSERT OR IGNORE INTO stand_in_removals (peer_key, text, ts, real_id, removed_at) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(peer_key, text, ts, real_id) DO UPDATE SET removed_at = excluded.removed_at`,
		peerKey, text, ts, realID, time.Now().Unix())
	return err
}

// RemoveStandInHere commits the exact-removal marker and all local deletion
// effects together. A reported failure must leave neither a dropped row nor
// a marker that would later suppress a real message.
func (s *Store) RemoveStandInHere(peerKey, text string, ts int64, msgID, realID int) error {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := recordStandInRemoval(tx, peerKey, text, ts, realID); err != nil {
		return err
	}
	autoDelete, err := deleteMessageTx(tx, peerKey, msgID)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if autoDelete {
		s.recordAutoDeleteRemovalLocked(peerKey, msgID)
	}
	return nil
}

// UpgradeStandInRemoval ties a removal that was recorded before Telegram reported
// its id to that id now: it upgrades the id-less record if one is waiting, and
// otherwise records the id on its own row. It reports whether a record now
// suppresses this id.
func (s *Store) UpgradeStandInRemoval(peerKey, text string, ts int64, realID int) (bool, error) {
	if realID <= 0 {
		return false, nil
	}
	// OR IGNORE: the exact id may already be recorded - a second removal of the
	// same send, or a removal written after the id was known - and a constraint
	// violation is not an error here, it is that answer.
	res, err := s.db.Exec(`UPDATE OR IGNORE stand_in_removals SET real_id = ? WHERE peer_key = ? AND text = ? AND ts = ? AND real_id = 0`,
		realID, peerKey, text, ts)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if n > 0 {
		return true, nil
	}
	// Nothing id-less was waiting for this id. That is the second of two
	// removals of the same text in the same second: one id-less record cannot
	// serve both, so this send's removal gets its own row, keyed on its own id.
	res, err = s.db.Exec(`INSERT OR IGNORE INTO stand_in_removals (peer_key, text, ts, real_id, removed_at) VALUES (?, ?, ?, ?, ?)`,
		peerKey, text, ts, realID, time.Now().Unix())
	if err != nil {
		return false, err
	}
	n, err = res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// TakeStandInRemoval reports whether the reader removed this exact message here,
// and consumes the record: one copy arrives once.
func (s *Store) TakeStandInRemoval(peerKey string, realID int) (bool, error) {
	if realID <= 0 {
		return false, nil
	}
	res, err := s.db.Exec(`DELETE FROM stand_in_removals WHERE peer_key = ? AND real_id = ?`, peerKey, realID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// HasStandInRemoval reports whether the reader removed this exact message here,
// without consuming the record. The caller that keeps a copy spends the record
// only after its store write has committed, so the write it guards can be
// retried instead of being spent before it happened.
func (s *Store) HasStandInRemoval(peerKey string, realID int) (bool, error) {
	if realID <= 0 {
		return false, nil
	}
	var one int
	err := s.db.QueryRow(`SELECT 1 FROM stand_in_removals WHERE peer_key = ? AND real_id = ? LIMIT 1`, peerKey, realID).Scan(&one)
	switch {
	case err == nil:
		return true, nil
	case errors.Is(err, sql.ErrNoRows):
		return false, nil
	default:
		return false, err
	}
}

// PruneStandInRemovals drops records old enough that no copy is still coming,
// so a channel watched for months does not accumulate them - including the ones
// whose id never arrived and so can never suppress anything.
func (s *Store) PruneStandInRemovals(before int64) error {
	_, err := s.db.Exec(`DELETE FROM stand_in_removals WHERE removed_at < ?`, before)
	return err
}
