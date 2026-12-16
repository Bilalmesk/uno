package store

import "context"

// RequireDialog checks exact membership without reading the entire chat list.
func (s *Store) RequireDialog(ctx context.Context, key string) error {
	var found int
	return s.db.QueryRowContext(ctx, "SELECT 1 FROM dialogs WHERE peer_key = ?", key).Scan(&found)
}

// CacheDialogActionRead preserves a newer message or read event that arrives
// while the per-dialog network request is in flight.
func (s *Store) CacheDialogActionRead(ctx context.Context, key string, top, inbox, unread int, mark bool) error {
	_, err := s.db.ExecContext(ctx, `UPDATE dialogs SET read_inbox = MAX(read_inbox, ?),
	  unread_mark = ?, unread = CASE WHEN top_message <= ? THEN ? ELSE unread END
	  WHERE peer_key = ? AND read_inbox <= ?`, inbox, boolInt(mark), top, unread, key, inbox)
	return err
}

// CacheDialogActionPlacement keeps Telegram's archive/pin combination
// together, since Telegram can unpin a conversation when it moves.
func (s *Store) CacheDialogActionPlacement(ctx context.Context, key string, folder int, pinned bool) error {
	_, err := s.db.ExecContext(ctx, "UPDATE dialogs SET folder = ?, pinned = ? WHERE peer_key = ?", folder, boolInt(pinned), key)
	return err
}

// ClearDialogHistory empties one chat's cached history after Telegram confirmed
// the clear, keeping the conversation row in the list.
func (s *Store) ClearDialogHistory(key string) error {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ?`, key); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM messages WHERE peer_key = ?`, key); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE dialogs SET unread = 0, unread_mark = 0, unread_mentions = 0,
top_message = 0, read_inbox = 0, read_outbox = 0 WHERE peer_key = ?`, key); err != nil {
		return err
	}
	return tx.Commit()
}

// DeleteDialog removes a conversation from the cache after Telegram confirmed
// that the account left or deleted it.
func (s *Store) DeleteDialog(key string) error {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ?`, key); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM messages WHERE peer_key = ?`, key); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM dialogs WHERE peer_key = ?`, key); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM peers WHERE key = ?`, key); err != nil {
		return err
	}
	return tx.Commit()
}
