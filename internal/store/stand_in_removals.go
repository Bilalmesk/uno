package store

import (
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
	_, err := s.db.Exec(`INSERT INTO stand_in_removals (peer_key, text, ts, real_id, removed_at) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(peer_key, text, ts) DO UPDATE SET real_id = excluded.real_id, removed_at = excluded.removed_at`,
		peerKey, text, ts, realID, time.Now().Unix())
	return err
}

// UpgradeStandInRemoval writes the exact id into a removal that was recorded
// before Telegram reported it. It reports whether a record was waiting for it.
func (s *Store) UpgradeStandInRemoval(peerKey, text string, ts int64, realID int) (bool, error) {
	if realID <= 0 {
		return false, nil
	}
	res, err := s.db.Exec(`UPDATE stand_in_removals SET real_id = ? WHERE peer_key = ? AND text = ? AND ts = ? AND real_id = 0`,
		realID, peerKey, text, ts)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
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

// PruneStandInRemovals drops records old enough that no copy is still coming,
// so a channel watched for months does not accumulate them - including the ones
// whose id never arrived and so can never suppress anything.
func (s *Store) PruneStandInRemovals(before int64) error {
	_, err := s.db.Exec(`DELETE FROM stand_in_removals WHERE removed_at < ?`, before)
	return err
}
