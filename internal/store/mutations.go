package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// TouchDialog updates only the fields a new message changes, leaving pin state
// and folder alone. An incoming item only increases unread if it advances
// the latest message and has not already been read.
func (s *Store) TouchDialog(peerKey string, topMessage int, orderTS int64, incUnread int) error {
	return s.TouchDialogMention(peerKey, topMessage, orderTS, incUnread, 0)
}

// TouchDialogMention is TouchDialog for a message that mentions the reader. The
// @ count only arrives with a whole dialog snapshot, so a mention that lands
// while the app is open would otherwise go unmarked until the next refresh. It
// takes the same guard as the unread count: a mention in a message at or behind
// the confirmed read cursor is not new.
func (s *Store) TouchDialogMention(peerKey string, topMessage int, orderTS int64, incUnread, incMention int) error {
	_, err := s.db.Exec(`
INSERT INTO dialogs (peer_key, pinned, unread, top_message, folder, order_ts, unread_mentions)
VALUES (?, 0, ?, ?, 0, ?, ?)
ON CONFLICT(peer_key) DO UPDATE SET
  top_message = MAX(dialogs.top_message, excluded.top_message),
  order_ts    = CASE WHEN excluded.order_ts > dialogs.order_ts
                      AND (excluded.top_message > dialogs.top_message OR excluded.top_message < 0 OR dialogs.order_ts = 0)
                    THEN excluded.order_ts ELSE dialogs.order_ts END,
  unread      = CASE WHEN excluded.unread > 0 AND excluded.top_message > MAX(dialogs.top_message, dialogs.read_inbox)
                     THEN dialogs.unread + excluded.unread ELSE dialogs.unread END,
  unread_mentions = CASE WHEN excluded.unread_mentions > 0 AND excluded.top_message > MAX(dialogs.top_message, dialogs.read_inbox)
                     THEN dialogs.unread_mentions + excluded.unread_mentions ELSE dialogs.unread_mentions END`,
		peerKey, maxInt(incUnread, 0), topMessage, orderTS, maxInt(incMention, 0))
	return err
}

// TouchPendingDialog moves a just-sent preview into place without storing
// its temporary ID as a Telegram message or advancing any receipt.
func (s *Store) TouchPendingDialog(peerKey string, orderTS int64) error {
	_, err := s.db.Exec(`INSERT INTO dialogs (peer_key,order_ts) VALUES (?,?)
 ON CONFLICT(peer_key) DO UPDATE SET order_ts=MAX(dialogs.order_ts,excluded.order_ts)`, peerKey, orderTS)
	return err
}

// SetPeerStatus records someone's online state: "online", "recently",
// "last_week", "last_month", or "" for unknown. statusAt is when they were last
// seen, for the offline case.
func (s *Store) SetPeerStatus(peerKey, status string, statusAt int64) error {
	_, err := s.db.Exec(`UPDATE peers SET status = ?, status_at = ? WHERE key = ? AND is_deleted = 0`, status, statusAt, peerKey)
	return err
}

// SetReadOutbox records how far the other side has read your messages.
func (s *Store) SetReadOutbox(peerKey string, maxID int) error {
	_, err := s.db.Exec(`UPDATE dialogs SET read_outbox = MAX(read_outbox, ?) WHERE peer_key = ?`, maxID, peerKey)
	return err
}

// ClearUnread marks a chat as read in the local cache. A read chat has no
// unread mentions left: the @ badge is drawn from the same row.
func (s *Store) ClearUnread(peerKey string) error {
	_, err := s.db.Exec(`UPDATE dialogs SET unread = 0, unread_mark = 0, unread_mentions = 0, read_inbox = MAX(read_inbox, top_message) WHERE peer_key = ?`, peerKey)
	return err
}

// DeleteMessage removes one message from the cache and the search index. The
// chat is part of the key: a channel or supergroup can share a numeric ID
// with other channels or the account-wide sequence.
func (s *Store) DeleteMessage(peerKey string, msgID int) error {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	autoDelete, err := deleteMessageTx(tx, peerKey, msgID)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if autoDelete {
		s.recordAutoDeleteRemovalLocked(peerKey, msgID)
	}
	return nil
}

// deleteMessageTx is shared with stand-in removal, where the exact-ID marker
// must be committed with the row, FTS and pin changes or not at all.
func deleteMessageTx(tx *sql.Tx, peerKey string, msgID int) (bool, error) {
	if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID); err != nil {
		return false, err
	}
	var autoDelete bool
	err := tx.QueryRow(`DELETE FROM messages WHERE peer_key = ? AND msg_id = ? RETURNING auto_delete`, peerKey, msgID).Scan(&autoDelete)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}
	// A pin is a pointer to a message. Once the message is gone the bar must go
	// with it, or tapping it says the message is no longer in the cache.
	if _, err := tx.Exec(`UPDATE dialogs SET pinned_message = 0 WHERE peer_key = ? AND pinned_message = ?`, peerKey, msgID); err != nil {
		return false, err
	}
	return autoDelete, nil
}

// PurgeStandIns removes the messages a previous run wrote locally before
// Telegram gave them an id. A stand-in is matched back to Telegram's own copy by
// a map that lives in memory, so after a restart the row can never be matched
// again: it sits beside the real message for ever, and deleting it is a request
// Telegram answers with an invalid id. Telegram's copy is the one that counts, so
// the leftovers go, and the peers and ids are returned so the open chat can be
// told.
func (s *Store) PurgeStandIns(base int) (map[string][]int, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.Query(`SELECT peer_key, msg_id FROM messages WHERE msg_id >= ?`, base)
	if err != nil {
		return nil, err
	}
	left := map[string][]int{}
	for rows.Next() {
		var peerKey string
		var msgID int
		if err := rows.Scan(&peerKey, &msgID); err != nil {
			rows.Close()
			return nil, err
		}
		left[peerKey] = append(left[peerKey], msgID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	for peerKey, ids := range left {
		for _, id := range ids {
			if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, peerKey, id); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(`DELETE FROM messages WHERE peer_key = ? AND msg_id = ?`, peerKey, id); err != nil {
				return nil, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return left, nil
}

// DeleteCommonMessages removes account-wide message IDs only from private
// chats and basic groups. Channels and supergroups have independent IDs.
// Keeping the row and FTS changes in one transaction avoids stale search hits.
func (s *Store) DeleteCommonMessages(ids []int) error {
	if len(ids) == 0 {
		return nil
	}
	s.refillMu.Lock()
	defer s.refillMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var removed []autoDeleteRemoval
	for len(ids) > 0 {
		n := min(len(ids), 128)
		args := make([]any, n)
		for i, id := range ids[:n] {
			args[i] = id
		}
		filter := " WHERE msg_id IN (?" + strings.Repeat(",?", n-1) + ") AND " + commonMessagePeers
		if _, err = tx.Exec("DELETE FROM messages_fts"+filter, args...); err != nil {
			return err
		}
		// Which rows go because of their timer, by chat: the record is per row,
		// so a page that only touched other chats is not thrown away with them.
		rows, err := tx.Query("SELECT peer_key, msg_id FROM messages"+filter+" AND auto_delete != 0", args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var row autoDeleteRemoval
			if err := rows.Scan(&row.peerKey, &row.msgID); err != nil {
				rows.Close()
				return err
			}
			removed = append(removed, row)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if _, err = tx.Exec("DELETE FROM messages"+filter, args...); err != nil {
			return err
		}
		if _, err = tx.Exec("UPDATE dialogs SET pinned_message = 0 WHERE pinned_message IN (?"+strings.Repeat(",?", n-1)+")", args...); err != nil {
			return err
		}
		ids = ids[n:]
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if len(removed) > 0 {
		s.recordAutoDeleteRemovalsLocked(removed)
	}
	return nil
}

const commonMessagePeers = "(peer_key GLOB 'user:*' OR peer_key GLOB 'chat:*')"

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
// Neither an expiring attachment nor a message with Telegram auto-delete may
// enter Keep Deleted. Write first to serialize the decision with cache
// updates, and remove the message and its search row in the same transaction.
func (s *Store) MarkDeleted(peerKey string, msgID int, at int64) (bool, error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`UPDATE messages SET deleted = 1, deleted_at = ? WHERE peer_key = ? AND msg_id = ? AND ttl <= 0 AND auto_delete = 0`, at, peerKey, msgID)
	if err != nil {
		return false, err
	}
	kept, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	if kept != 0 {
		// A kept message keeps its text, not the wording it had before it was
		// deleted: the other side took the message back, and the versions are the
		// same text in another column. This is the path that forgot.
		if err := dropEditHistory(txExec{tx: tx}, peerKey, msgID); err != nil {
			return false, err
		}
		if err := tx.Commit(); err != nil {
			return false, err
		}
		return true, nil
	}
	var autoDelete bool
	err = tx.QueryRow(`DELETE FROM messages WHERE peer_key = ? AND msg_id = ? AND (ttl > 0 OR auto_delete != 0) RETURNING auto_delete`, peerKey, msgID).Scan(&autoDelete)
	switch {
	case err == nil:
		if _, err := tx.Exec(`DELETE FROM messages_fts WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID); err != nil {
			return false, err
		}
		if _, err := tx.Exec(`UPDATE dialogs SET pinned_message = 0 WHERE peer_key = ? AND pinned_message = ?`, peerKey, msgID); err != nil {
			return false, err
		}
	case errors.Is(err, sql.ErrNoRows):
	default:
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	if autoDelete {
		s.recordAutoDeleteRemovalLocked(peerKey, msgID)
	}
	return false, nil
}

// SupersedeMessage records the text a message had before it was edited, so the
// version the server replaced can still be read - and appends it to the list of
// every version the message has had, oldest first.
//
// The list is read and written in one transaction because two edits arriving
// close together must not each read the same history and have the second write
// drop the first's version. PrevText and PrevTS stay as the newest previous
// version, because older rows and the current line read them.
// How many times an edit is allowed to lose to another writer before the
// version is given up on, and how long the first wait is. Three attempts cover
// a burst of edits landing together; the wait doubles so a writer that is
// taking its time is not hammered.
const (
	editWriteAttempts = 3
	editWriteBackoff  = 40 * time.Millisecond
)

// SupersedeMessage records the wording an edit replaced, appended to the list
// the row already carries.
//
// The write is retried when it loses to another writer. The list is the whole
// point of the feature, and a version dropped under exactly the condition the
// list exists for is worse than no list at all: the row would say the message
// was edited twice and show one older version.
func (s *Store) SupersedeMessage(peerKey string, msgID int, prevText string, at int64) error {
	var err error
	for attempt := 1; attempt <= editWriteAttempts; attempt++ {
		if err = s.appendEditVersion(peerKey, msgID, prevText, at); err == nil {
			return nil
		}
		if !isBusyError(err) {
			return err
		}
		if attempt < editWriteAttempts {
			time.Sleep(editWriteBackoff * time.Duration(attempt))
		}
	}
	return fmt.Errorf("record the version message %d in %s replaced, after %d attempts: %w", msgID, peerKey, editWriteAttempts, err)
}

// appendEditVersion takes the write lock before it reads.
//
// A deferred transaction reads first and asks to write afterwards. If another
// connection wrote in between, SQLite answers SQLITE_BUSY_SNAPSHOT, and
// busy_timeout does not help: waiting cannot repair a snapshot that is already
// stale. That is the path that lost a version, and the retry above is what
// saves it - this function would be correct with a plain BEGIN, just busier,
// because a lost attempt would re-read and land on the next one. Taking the
// lock up front is what keeps the common case from needing that second attempt,
// and it keeps this read from seeing a list another writer is in the middle of
// replacing. It narrows the window; the retry is what closes it.
func (s *Store) appendEditVersion(peerKey string, msgID int, prevText string, at int64) error {
	ctx := context.Background()
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			_, _ = conn.ExecContext(ctx, "ROLLBACK")
		}
	}()
	var history string
	var deleted, ttl, noforwards, editHide, autoDelete int
	err = conn.QueryRowContext(ctx, `SELECT edit_history, deleted, ttl, noforwards, COALESCE(edit_hide, 0), auto_delete
		FROM messages WHERE peer_key = ? AND msg_id = ?`,
		peerKey, msgID).Scan(&history, &deleted, &ttl, &noforwards, &editHide, &autoDelete)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	// Nothing may be kept for this message, and anything kept before this answer
	// arrived goes now - whether or not there is a list to drop, because a row
	// with a previous version and no list is the same text in a different column.
	// Protection lifted later does not bring it back: it is gone, and the next
	// edit starts a new list from what the message says then.
	keep := Message{Deleted: deleted == 1, TTL: ttl, Noforwards: Protection(noforwards), AutoDelete: autoDelete == 1}
	if editHide == 1 {
		hidden := true
		keep.EditHide = &hidden
	}
	if !s.MayKeepVersion(keep) {
		if err := dropEditHistory(connExec{conn: conn, ctx: ctx}, peerKey, msgID); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
			return err
		}
		done = true
		return nil
	}
	// The one window a deferred transaction cannot survive is between the read
	// and the write, and there is no way to hold it open from outside. A test
	// sets this to a function that lets another connection commit there, which
	// is how the snapshot conflict is reproduced on demand rather than hoped
	// for. It is nil in the shipped binary.
	if s.editAfterRead != nil {
		s.editAfterRead()
	}
	versions := decodeEditHistory(history)
	versions = append(versions, EditVersion{Text: prevText, TS: at})
	// The trim runs here, in the same transaction as the append, so the cap
	// cannot cost a version that was not superseded: a failed attempt rolls back
	// and trims nothing, and a retried attempt appends once. What it does drop
	// is the oldest version once there are more than MaxEditHistory, which is
	// the point of the bound.
	if len(versions) > MaxEditHistory {
		versions = versions[len(versions)-MaxEditHistory:]
	}
	encoded, err := json.Marshal(versions)
	if err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, `UPDATE messages SET prev_text = ?, prev_ts = ?, edit_history = ? WHERE peer_key = ? AND msg_id = ?`,
		prevText, at, string(encoded), peerKey, msgID); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return err
	}
	done = true
	return nil
}

// IsBusy reports whether the error is another connection holding the write,
// which is worth another attempt. Callers outside the store - the keep switch,
// for one - need the same answer.
func IsBusy(err error) bool { return isBusyError(err) }

// isBusyError says whether another connection held the write. modernc reports
// it as "database is locked" and, for the snapshot case, SQLITE_BUSY_SNAPSHOT;
// both are worth another attempt, and nothing else is.
func isBusyError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "busy") || strings.Contains(message, "database is locked")
}

// PeersForMessage lists cached chats in the common ID sequence, excluding
// channels and supergroups. More than one answer is unsafe to attribute.
func (s *Store) PeersForMessage(msgID int) ([]string, error) {
	rows, err := s.db.Query("SELECT peer_key FROM messages WHERE msg_id = ? AND "+commonMessagePeers, msgID)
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
