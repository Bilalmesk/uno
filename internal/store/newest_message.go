package store

import (
	"database/sql"
	"errors"
)

// NewestMessageID is the newest message id this store holds for a chat.
//
// A channel gap recovery stops here. When Telegram answers a channel difference
// with "too long", the messages between the newest one on disk and the
// channel's top message are exactly what the gap left behind, and this is the
// number that bounds the refetch: paging down from the top stops as soon as it
// reaches a message at or below this id, and everything under it is already
// there.
//
// found is false for a chat with no rows. That is a gap with nothing to stop
// at, not a failure to read: the caller fetches its bounded window and says how
// far it got.
func (s *Store) NewestMessageID(peerKey string) (int, bool, error) {
	var id sql.NullInt64
	err := s.db.QueryRow(`SELECT MAX(msg_id) FROM messages WHERE peer_key = ?`, peerKey).Scan(&id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, false, nil
		}
		return 0, false, err
	}
	if !id.Valid || id.Int64 <= 0 {
		return 0, false, nil
	}
	return int(id.Int64), true, nil
}
