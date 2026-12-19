package store

import (
	"errors"
	"strconv"
)

// JoinRequestRow is one person waiting to be let into a channel.
//
// Account is part of the row, not only of the table: the same channel id means
// a different channel under a different login, so a row that outlived the
// account it was fetched for would list strangers as waiting in a channel this
// account has never administered.
type JoinRequestRow struct {
	Account     string `json:"account"`
	Channel     string `json:"channel"`
	UserKey     string `json:"user_key"`
	UserID      int64  `json:"user_id"`
	Name        string `json:"name"`
	Username    string `json:"username"`
	RequestedAt int64  `json:"requested_at"`
}

// ReplaceJoinRequests rewrites the waiting set for one account and channel.
//
// A replace rather than an upsert: the list Telegram returns is the whole truth
// for that channel, and someone who withdrew their request has to disappear
// from the cache rather than linger as a row nobody can act on.
func (s *Store) ReplaceJoinRequests(account, channel string, rows []JoinRequestRow) error {
	if account == "" || channel == "" {
		return errors.New("a join-request cache needs an account and a channel")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM join_requests WHERE account = ? AND channel = ?`, account, channel); err != nil {
		return err
	}
	for _, row := range rows {
		userKey := row.UserKey
		if userKey == "" && row.UserID > 0 {
			userKey = "user:" + strconv.FormatInt(row.UserID, 10)
		}
		if userKey == "" {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO join_requests (account, channel, user_key, user_id, name, username, requested_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(account, channel, user_key) DO UPDATE SET
  user_id = excluded.user_id, name = excluded.name, username = excluded.username, requested_at = excluded.requested_at`,
			account, channel, userKey, row.UserID, row.Name, row.Username, row.RequestedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ListJoinRequests returns the cached waiting set, newest request first.
func (s *Store) ListJoinRequests(account, channel string) ([]JoinRequestRow, error) {
	out := []JoinRequestRow{}
	if account == "" || channel == "" {
		return out, nil
	}
	rows, err := s.db.Query(`SELECT account, channel, user_key, user_id, name, username, requested_at
FROM join_requests WHERE account = ? AND channel = ? ORDER BY requested_at DESC, user_key ASC`, account, channel)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var row JoinRequestRow
		if err := rows.Scan(&row.Account, &row.Channel, &row.UserKey, &row.UserID, &row.Name, &row.Username, &row.RequestedAt); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

// DropJoinRequest removes one person's cached row once their request has been
// decided, so the next read of the cache does not still say they are waiting.
// The second return says whether a row was actually there.
func (s *Store) DropJoinRequest(account, channel, userKey string) (bool, error) {
	if account == "" || channel == "" || userKey == "" {
		return false, errors.New("dropping a join request needs an account, a channel and a person")
	}
	result, err := s.db.Exec(`DELETE FROM join_requests WHERE account = ? AND channel = ? AND user_key = ?`, account, channel, userKey)
	if err != nil {
		return false, err
	}
	affected, err := result.RowsAffected()
	return affected > 0, err
}
