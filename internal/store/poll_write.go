package store

import (
	"database/sql"
	"errors"
)

// UpdateMessagePoll rewrites the poll on one cached message in place.
//
// It is an update and never an upsert. A vote's answer arrives a moment after
// the click, and the message may have been deleted in between: an upsert would
// put a deleted message back. The write is also scoped to the poll it belongs
// to by requiring the row to still hold exactly the media the caller merged
// from, so results cannot land on a message whose media was replaced with
// another poll. The second return is false when the row was gone or had moved
// on, which the caller reports rather than repairing.
func (s *Store) UpdateMessagePoll(peerKey string, msgID int, update func(existing string) (string, error)) (string, bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()

	var existing string
	err = tx.QueryRow(`SELECT media_json FROM messages
WHERE peer_key = ? AND msg_id = ? AND media_kind = 'poll' AND deleted = 0`, peerKey, msgID).Scan(&existing)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	next, err := update(existing)
	if err != nil {
		return "", false, err
	}
	if next == "" || next == existing {
		return existing, false, nil
	}
	var written int
	err = tx.QueryRow(`UPDATE messages SET media_json = ?
WHERE peer_key = ? AND msg_id = ? AND media_kind = 'poll' AND deleted = 0 AND media_json = ?
RETURNING msg_id`, next, peerKey, msgID, existing).Scan(&written)
	if errors.Is(err, sql.ErrNoRows) {
		// Deleted, or its media changed to something else, between the read and
		// the write. Nothing is applied and nothing is restored.
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if err := tx.Commit(); err != nil {
		return "", false, err
	}
	return next, true, nil
}
