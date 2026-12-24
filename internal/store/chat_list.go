package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// PeersByKeys loads only the identities requested by a history or dialog
// view. Unknown keys are absent. Chunk the unique keys so large chat lists
// stay within SQLite's bound parameter limit.
func (s *Store) PeersByKeys(ctx context.Context, keys []string) (map[string]Peer, error) {
	const batchSize = 400
	found := make(map[string]Peer)
	seen := make(map[string]bool, len(keys))
	args := make([]any, 0, batchSize)
	read := func() error {
		rows, err := s.db.QueryContext(ctx, "SELECT "+peerColumns+" FROM peers WHERE key IN ("+
			strings.Repeat("?,", len(args)-1)+"?)", args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanPeer(rows)
			if err != nil {
				return err
			}
			found[p.Key] = p
		}
		return rows.Err()
	}
	for _, key := range keys {
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		args = append(args, key)
		if len(args) == batchSize {
			if err := read(); err != nil {
				return found, err
			}
			args = args[:0]
		}
	}
	if len(args) > 0 {
		return found, read()
	}
	return found, nil
}

// HistoryReadMarkers reads only the opened chat. A linked post can have no
// dialog; a live message or pending send can create a placeholder dialog with
// a default zero. Only a full dialog snapshot or confirmed read proves zero.
// Positive valid legacy cursors remain usable after the additive migration.
func (s *Store) HistoryReadMarkers(ctx context.Context, key string) (inbox, outbox int, known bool, err error) {
	var recorded bool
	err = s.db.QueryRowContext(ctx, "SELECT read_inbox, read_outbox, read_inbox_known FROM dialogs WHERE peer_key = ?", key).Scan(&inbox, &outbox, &recorded)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, false, nil
	}
	known = err == nil && inbox >= 0 && inbox <= 2147483647 && (recorded || inbox > 0)
	return inbox, outbox, known, err
}

// DialogPreviews batches the two lookups previously issued per chat. One
// backwards seek per dialog on (peer_key, msg_id) finds its newest cached
// message even if Telegram's top_message isn't in the local window yet.
func (s *Store) DialogPreviews(ctx context.Context) (map[string]Peer, map[string]*Message, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT "+peerColumns+" FROM peers WHERE key IN (SELECT peer_key FROM dialogs)")
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	peers := make(map[string]Peer)
	for rows.Next() {
		p, err := scanPeer(rows)
		if err != nil {
			return nil, nil, err
		}
		peers[p.Key] = p
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	latest, err := s.db.QueryContext(ctx, `SELECT `+messageColumns+` FROM messages WHERE rowid IN (
		SELECT (SELECT m.rowid FROM messages m WHERE m.peer_key=d.peer_key AND m.hidden=0 ORDER BY m.msg_id DESC LIMIT 1)
		FROM dialogs d)`)
	if err != nil {
		return nil, nil, err
	}
	messages, err := scanMessages(latest)
	if err != nil {
		return nil, nil, err
	}
	last := make(map[string]*Message, len(messages))
	for i := range messages {
		last[messages[i].PeerKey] = &messages[i]
	}
	return peers, last, nil
}
