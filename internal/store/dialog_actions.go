package store

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
)

// RequireDialog checks exact membership without reading the entire chat list.
func (s *Store) RequireDialog(ctx context.Context, key string) error {
	var found int
	return s.db.QueryRowContext(ctx, "SELECT 1 FROM dialogs WHERE peer_key = ?", key).Scan(&found)
}

// DialogReadCursors returns a chat's current read cursors: the server-confirmed
// floor, the provisional viewport floor and the newest known message. found is
// false when the chat has no cached dialog row.
func (s *Store) DialogReadCursors(ctx context.Context, key string) (readInbox, provisional, top int, found bool, err error) {
	err = s.db.QueryRowContext(ctx,
		"SELECT read_inbox, read_provisional, top_message FROM dialogs WHERE peer_key = ?", key).
		Scan(&readInbox, &provisional, &top)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, 0, false, nil
	}
	if err != nil {
		return 0, 0, 0, false, err
	}
	return readInbox, provisional, top, true, nil
}

// CacheDialogActionRead preserves a newer message or read event that arrives
// while the per-dialog network request is in flight.
func (s *Store) CacheDialogActionRead(ctx context.Context, key string, top, inbox, unread int, mark bool) error {
	defer s.dialogMutation(key)()
	_, err := s.db.ExecContext(ctx, `UPDATE dialogs SET read_inbox = MAX(read_inbox, ?), read_inbox_known = 1,
	  read_provisional = MAX(read_provisional, ?),
	  unread_mark = ?, unread = CASE WHEN top_message <= ? THEN ? ELSE unread END
	  WHERE peer_key = ? AND read_inbox <= ?`, inbox, inbox, boolInt(mark), top, unread, key, inbox)
	return err
}

// ConfirmReadThrough must not consume a new arrival or a newer receipt while
// Telegram is answering an older read. Unlike a dialog refresh there is no
// authoritative unread count for messages after the requested boundary.
func (s *Store) ConfirmReadThrough(ctx context.Context, key string, maxID int) (bool, error) {
	defer s.dialogMutation(key)()
	// A previous build put local stand-ins in top_message and sometimes
	// read_inbox. Repair only a proven boundary in this exact chat. An older
	// receipt must not consume a newer cached row, even between insertion and
	// TouchDialog. The composite (peer_key,msg_id) index bounds both checks.
	result, err := s.db.ExecContext(ctx, `UPDATE dialogs SET unread=0, unread_mark=0, unread_mentions=0, read_inbox=?2, read_inbox_known=1,
 read_provisional = CASE WHEN read_provisional < ?2 THEN ?2 ELSE read_provisional END,
 top_message=CASE WHEN top_message>2147483647 THEN ?2 ELSE top_message END
 WHERE peer_key=?1 AND (read_inbox<=?2 OR read_inbox>2147483647)
 AND (top_message<=?2 OR (top_message>2147483647 AND EXISTS (
 SELECT 1 FROM messages WHERE peer_key=?1 AND msg_id=?2 AND deleted=0)))
 AND NOT EXISTS (SELECT 1 FROM messages WHERE peer_key=?1 AND msg_id>?2 AND msg_id<=2147483647 AND deleted=0)`, key, maxID)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n > 0, err
}

// ProvisionalReadThrough records how far the reader has looked while walking
// an unread chat from its first unseen message. It never touches the
// server-confirmed read_inbox, the unread count or the manual unread mark: the
// cache may be incomplete, so a count of cached rows is not evidence of what
// remains on Telegram. The authoritative cursor and remaining count arrive
// only from Telegram's own read update. A boundary at or past the newest
// message is refused: that is a whole-chat read and belongs to
// ConfirmReadThrough, whose mid-flight arrival guard this path must not bypass.
func (s *Store) ProvisionalReadThrough(ctx context.Context, key string, maxID int) (bool, int, error) {
	result, err := s.db.ExecContext(ctx, `UPDATE dialogs SET read_provisional = ?2
 WHERE peer_key = ?1 AND read_provisional < ?2 AND ?2 < top_message AND top_message <= 2147483647`, key, maxID)
	if err != nil {
		return false, 0, err
	}
	n, err := result.RowsAffected()
	if err != nil || n == 0 {
		return false, 0, err
	}
	var provisional int
	if err := s.db.QueryRowContext(ctx,
		"SELECT read_provisional FROM dialogs WHERE peer_key = ?", key).Scan(&provisional); err != nil {
		return true, 0, err
	}
	return true, provisional, nil
}

// CacheDialogActionPlacement keeps Telegram's archive/pin combination
// together, since Telegram can unpin a conversation when it moves.
func (s *Store) CacheDialogActionPlacement(ctx context.Context, key string, folder int, pinned bool) error {
	defer s.dialogMutation(key)()
	_, err := s.db.ExecContext(ctx, "UPDATE dialogs SET folder = ?, pinned = ? WHERE peer_key = ?", folder, boolInt(pinned), key)
	return err
}

// ClearDialogHistory empties one chat's cached history after Telegram confirmed
// the clear, keeping the conversation row in the list. The media downloaded from
// that chat goes with it: clearing a history is a person saying they do not want
// that conversation's pictures, and leaving the files on disk would ignore them.
func (s *Store) ClearDialogHistory(key string) error {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	defer s.dialogMutation(key)()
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
	paths, err := dropPeerMedia(tx, key)
	if err != nil {
		return err
	}
	// The pin goes with the history: a bar left pointing at a message that no
	// longer exists opens onto "this message is not in the cache".
	if _, err := tx.Exec(`UPDATE dialogs SET unread = 0, unread_mark = 0, unread_mentions = 0, pinned_message = 0,
top_message = 0, read_inbox = 0, read_inbox_known = 0, read_outbox = 0 WHERE peer_key = ?`, key); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.retirePeerReplyReadsLocked(key)
	removeCachedFiles(paths)
	return nil
}

// DeleteDialog removes a conversation from the cache after Telegram confirmed
// that the account left or deleted it.
func (s *Store) DeleteDialog(key string) error {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	defer s.dialogMutation(key)()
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
	paths, err := dropPeerMedia(tx, key)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM peers WHERE key = ?`, key); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.retirePeerReplyReadsLocked(key)
	removeCachedFiles(paths)
	return nil
}

// dropPeerMedia removes the cached media rows of one chat and returns the files
// to delete once the transaction commits. A media id starts with the peer key
// and a separator, so a LIKE on the key plus a separator cannot reach another
// chat: "user:1:" does not match "user:10:5". Custom emoji are shared by every
// chat and are left alone.
func dropPeerMedia(tx *sql.Tx, key string) ([]string, error) {
	pattern := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(key) + `:%`
	rows, err := tx.Query(`SELECT path FROM media WHERE id LIKE ? ESCAPE '\' AND id NOT LIKE 'custom:%'`, pattern)
	if err != nil {
		return nil, err
	}
	var paths []string
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			rows.Close()
			return nil, err
		}
		if path != "" {
			paths = append(paths, path)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	if _, err := tx.Exec(`DELETE FROM media WHERE id LIKE ? ESCAPE '\' AND id NOT LIKE 'custom:%'`, pattern); err != nil {
		return nil, err
	}
	return paths, nil
}

// removeCachedFiles unlinks files the cache owns. A file that is already gone,
// or one the user saved elsewhere, is not an error: the row that pointed at it
// is gone either way.
func removeCachedFiles(paths []string) {
	for _, path := range paths {
		_ = os.Remove(path)
	}
}
