package store

import (
	"database/sql"
	"errors"
	"strings"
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
	defer s.dialogMutation(peerKey)()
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
	defer s.dialogMutation(peerKey)()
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
	defer s.dialogMutation(peerKey)()
	_, err := s.db.Exec(`UPDATE dialogs SET read_outbox = MAX(read_outbox, ?) WHERE peer_key = ?`, maxID, peerKey)
	return err
}

// ClearUnread marks a chat as read in the local cache. A read chat has no
// unread mentions left: the @ badge is drawn from the same row.
func (s *Store) ClearUnread(peerKey string) error {
	defer s.dialogMutation(peerKey)()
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
	s.retireReplyReadsLocked(peerKey, msgID)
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
	allIDs := ids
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
		if _, err = tx.Exec("UPDATE dialogs SET pinned_message = 0 WHERE pinned_message IN (?"+strings.Repeat(",?", n-1)+") AND "+commonMessagePeers, args...); err != nil {
			return err
		}
		ids = ids[n:]
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.retireCommonReplyReadsLocked(allIDs, "")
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
	return s.markDeletedLocked(peerKey, msgID, at)
}

// MarkCommonDeleted resolves and applies an account-wide keep decision under
// the same lock as an arriving quote. Absence cannot race an in-flight insert.
// An ambiguous existing cache is left alone, as before; no remote read may
// add yet another candidate to it.
func (s *Store) MarkCommonDeleted(msgID int, at int64) (peer string, kept, ambiguous bool, err error) {
	s.refillMu.Lock()
	defer s.refillMu.Unlock()
	peers, err := s.PeersForMessage(msgID)
	if err != nil || len(peers) == 0 {
		s.retireCommonReplyReadsLocked([]int{msgID}, "")
		return "", false, false, err
	}
	if len(peers) > 1 {
		s.retireCommonReplyReadsLocked([]int{msgID}, "")
		return "", false, true, nil
	}
	peer = peers[0]
	kept, err = s.markDeletedLocked(peer, msgID, at)
	if err != nil {
		return peer, false, false, err
	}
	// The only allowed canonical source is the exact row the keep decision
	// retained; other common-sequence identities cannot use this old read.
	except := ""
	if kept {
		except = peer
	}
	s.retireCommonReplyReadsLocked([]int{msgID}, except)
	return peer, kept, false, nil
}

func (s *Store) markDeletedLocked(peerKey string, msgID int, at int64) (bool, error) {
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
		s.keepReplyReadsLocked(peerKey, msgID)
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
	s.retireReplyReadsLocked(peerKey, msgID)
	if autoDelete {
		s.recordAutoDeleteRemovalLocked(peerKey, msgID)
	}
	return false, nil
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
