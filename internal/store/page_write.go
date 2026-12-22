package store

import (
	"database/sql"
	"errors"
	"strings"
)

// UpdateMessagePage rewrites a cached message's link preview in place.
//
// It is an update and never an upsert, for the same reason a poll vote is: the
// preview arrives a moment after the message, and the message may have been
// deleted in between. The write is scoped to the preview it belongs to by
// requiring the row to still hold exactly the media the caller merged from, so a
// preview cannot land on a message whose media was replaced. The second return
// is false when the row was gone or had moved on, which the caller reports
// rather than repairing.
func (s *Store) UpdateMessagePage(peerKey string, msgID int, update func(existing string) (string, error)) (string, bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()

	var existing string
	err = tx.QueryRow(`SELECT media_json FROM messages
WHERE peer_key = ? AND msg_id = ? AND media_kind = 'page' AND deleted = 0`, peerKey, msgID).Scan(&existing)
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
WHERE peer_key = ? AND msg_id = ? AND media_kind = 'page' AND deleted = 0 AND media_json = ?
RETURNING msg_id`, next, peerKey, msgID, existing).Scan(&written)
	if errors.Is(err, sql.ErrNoRows) {
		// Deleted, or its media changed, between the read and the write. Nothing
		// is applied and nothing is restored.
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

// PendingPageMessages finds the messages whose preview has not arrived yet and
// whose text carries the address the finished preview names.
//
// Telegram resolves a pending preview with an update that carries the webpage
// and nothing else - no peer, no message id - so the address is the only thing
// that ties the two together. The match is on the message's own text, which is
// where the link the person sent actually is.
func (s *Store) PendingPageMessages(address string) ([]Message, error) {
	address = strings.TrimSpace(address)
	if address == "" {
		return nil, nil
	}
	rows, err := s.db.Query(`SELECT `+messageColumns+` FROM messages
WHERE media_kind = 'page' AND deleted = 0
  AND media_json LIKE '%"pending":true%'
  AND text LIKE ? ESCAPE '\'`, "%"+escapeLike(address)+"%")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanMessages(rows)
}

// escapeLike keeps a URL's own % and _ from acting as wildcards, so an address
// matches the message that carries it and nothing else.
func escapeLike(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(value)
}
