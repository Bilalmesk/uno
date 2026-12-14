package store

// TouchDialog updates only the fields a new message changes, leaving pin state
// and folder alone. incUnread adds to the unread counter when positive.
func (s *Store) TouchDialog(peerKey string, topMessage int, orderTS int64, incUnread int) error {
	_, err := s.db.Exec(`
INSERT INTO dialogs (peer_key, pinned, unread, top_message, folder, order_ts)
VALUES (?, 0, ?, ?, 0, ?)
ON CONFLICT(peer_key) DO UPDATE SET
  top_message = MAX(dialogs.top_message, excluded.top_message),
  order_ts    = CASE WHEN excluded.order_ts > dialogs.order_ts THEN excluded.order_ts ELSE dialogs.order_ts END,
  unread      = CASE WHEN ? > 0 THEN dialogs.unread + ? ELSE dialogs.unread END`,
		peerKey, maxInt(incUnread, 0), topMessage, orderTS, incUnread, incUnread)
	return err
}

// SetPeerStatus records someone's online state: "online", "recently",
// "last_week", "last_month", or "" for unknown. statusAt is when they were last
// seen, for the offline case.
func (s *Store) SetPeerStatus(peerKey, status string, statusAt int64) error {
	_, err := s.db.Exec(`UPDATE peers SET status = ?, status_at = ? WHERE key = ?`, status, statusAt, peerKey)
	return err
}

// SetReadOutbox records how far the other side has read your messages.
func (s *Store) SetReadOutbox(peerKey string, maxID int) error {
	_, err := s.db.Exec(`UPDATE dialogs SET read_outbox = MAX(read_outbox, ?) WHERE peer_key = ?`, maxID, peerKey)
	return err
}

// ClearUnread marks a chat as read in the local cache.
func (s *Store) ClearUnread(peerKey string) error {
	_, err := s.db.Exec(`UPDATE dialogs SET unread = 0, read_inbox = MAX(read_inbox, top_message) WHERE peer_key = ?`, peerKey)
	return err
}

// DeleteMessage removes one message from the cache and the search index. The
// chat is part of the key: every chat numbers its own messages, so deleting by
// id alone wipes the same number out of every conversation.
func (s *Store) DeleteMessage(peerKey string, msgID int) error {
	if _, err := s.db.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID); err != nil {
		return err
	}
	_, err := s.db.Exec(`DELETE FROM messages WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID)
	return err
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
