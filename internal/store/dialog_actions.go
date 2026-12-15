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
