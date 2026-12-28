package store

// HideMessage hides one message on this device, or puts it back.
//
// Telegram is never told. The row stays in the cache, in its chat and in the
// search index's backing table; only this device's own flag changes, so the
// message is still there for every other client and for every other session of
// this account. That is the point of the action: it is the answer to "I do not
// want to see this again here" that does not tell the other side anything.
//
// The flag is a column on the message, not a list beside it, so a refetch of the
// same message keeps the choice: the upsert that brings the message back does
// not carry the column and so cannot clear it. A message this device drops from
// the cache and then reads again starts unhidden, which is why clearing a chat's
// history forgets its hides as well.
func (s *Store) HideMessage(peerKey string, msgID int, hidden bool) (bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	value := 0
	if hidden {
		value = 1
	}
	res, err := s.db.Exec(`UPDATE messages SET hidden = ? WHERE peer_key = ? AND msg_id = ?`, value, peerKey, msgID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if n > 0 {
		s.retireReplyKeyboardReadsLocked(peerKey)
	}
	return n > 0, nil
}

// HiddenCount is how many messages this chat holds out of sight, for the line
// that offers to show them.
func (s *Store) HiddenCount(peerKey string) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE peer_key = ? AND hidden = 1`, peerKey).Scan(&n)
	return n, err
}
