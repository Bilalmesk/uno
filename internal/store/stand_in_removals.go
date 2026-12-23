package store

import (
	"time"
)

// StandInMatchWindow is how far apart a stand-in's own clock and Telegram's
// stamp may be and still be the same message, in seconds. The in-memory match
// uses the same window; a removal recorded here has to recognise the copy the
// same way, or the message comes back.
const StandInMatchWindow = 300

// RecordStandInRemoval remembers that the reader removed, on this device, a
// message this machine wrote before Telegram gave it an id.
//
// The row is gone and the map that matched it to Telegram's copy is in memory,
// so the text and the time the local row carried are the only things left to
// recognise the copy by. Keeping them is what stops the copy from putting the
// message back - including after a restart, which is exactly when the map is
// empty and the row has been purged.
func (s *Store) RecordStandInRemoval(peerKey, text string, ts int64) error {
	_, err := s.db.Exec(`INSERT INTO stand_in_removals (peer_key, text, ts, removed_at) VALUES (?, ?, ?, ?)
ON CONFLICT(peer_key, text, ts) DO UPDATE SET removed_at = excluded.removed_at`,
		peerKey, text, ts, time.Now().Unix())
	return err
}

// TakeStandInRemoval reports whether the reader removed this message here, and
// consumes the record: one copy arrives once, and a record left behind would
// drop a later message that happened to carry the same text.
func (s *Store) TakeStandInRemoval(peerKey, text string, ts int64) (bool, error) {
	res, err := s.db.Exec(`DELETE FROM stand_in_removals
WHERE peer_key = ? AND text = ? AND ABS(ts - ?) < ?`, peerKey, text, ts, StandInMatchWindow)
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
// so a channel watched for months does not accumulate them. The age is when the
// removal was recorded, not the message's own stamp: the stamp is the local
// clock of a stand-in, and a device with a wrong clock would otherwise lose its
// removals at once.
func (s *Store) PruneStandInRemovals(before int64) error {
	_, err := s.db.Exec(`DELETE FROM stand_in_removals WHERE removed_at < ?`, before)
	return err
}
