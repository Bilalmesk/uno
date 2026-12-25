package store

import (
	"database/sql"
	"errors"
)

// GetKVChecked is for policy-bearing settings where a failed database read
// must never be confused with an absent key. Existing best-effort callers
// retain GetKV's historical behavior.
func (s *Store) GetKVChecked(k string) (string, bool, error) {
	var v string
	err := s.db.QueryRow(`SELECT v FROM kv WHERE k = ?`, k).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return v, true, nil
}
