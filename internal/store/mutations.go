package store

import (
	"database/sql"
	"errors"
)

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

// MarkDeleted keeps a message the other side deleted, marked as deleted rather
// than removed, and reports whether it was kept. Text and media stay where they
// are; the interface draws the row as deleted.
//
// A message with a self-destruct timer is never kept. Telegram's API terms,
// section 1.4, names "preventing self-destructing content from disappearing" as
// interfering with basic functionality, and the timer is the other person's
// choice, not a recall. So a TTL row is deleted here and the caller is told it
// was not kept.
func (s *Store) MarkDeleted(peerKey string, msgID int, at int64) (bool, error) {
	var ttl int
	err := s.db.QueryRow(`SELECT ttl FROM messages WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID).Scan(&ttl)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if ttl > 0 {
		return false, s.DeleteMessage(peerKey, msgID)
	}
	if _, err := s.db.Exec(`UPDATE messages SET deleted = 1, deleted_at = ? WHERE peer_key = ? AND msg_id = ?`, at, peerKey, msgID); err != nil {
		return false, err
	}
	return true, nil
}

// SupersedeMessage records the text a message had before it was edited, so the
// version the server replaced can still be read. Only the last version is kept.
func (s *Store) SupersedeMessage(peerKey string, msgID int, prevText string, at int64) error {
	_, err := s.db.Exec(`UPDATE messages SET prev_text = ?, prev_ts = ? WHERE peer_key = ? AND msg_id = ?`, prevText, at, peerKey, msgID)
	return err
}

// PeersForMessage lists the cached chats that hold this message id. A delete in
// a private chat names ids and not the chat, and every chat numbers its own
// messages, so this is how the chat is found again. More than one answer means
// it cannot be attributed safely.
func (s *Store) PeersForMessage(msgID int) ([]string, error) {
	rows, err := s.db.Query(`SELECT peer_key FROM messages WHERE msg_id = ?`, msgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}
