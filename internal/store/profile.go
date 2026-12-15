package store

import (
	"database/sql"
	"errors"
	"strconv"
)

var ErrAmbiguousProfile = errors.New("Uno found more than one older account in this profile. Add a separate account; the old cache has been left unchanged.")

// ClaimTelegramOwner binds a profile's cache to its first confirmed Telegram
// identity. Successive sign-ins to that same account can reuse it; a different
// identity may not. The binding survives explicit sign-out and removes no data.
func (s *Store) ClaimTelegramOwner(userID int64) (bool, error) {
	const key = "uno.profile.telegram-owner.v1"
	want := strconv.FormatInt(userID, 10)
	// Installations that predate profile binding already remember their
	// authenticated self in peers. Adopt that owner, not a replacement
	// session that might have been put in the profile directory.
	if _, err := s.db.Exec(`INSERT INTO kv (k, v)
SELECT ?, COALESCE((SELECT CAST(id AS TEXT) FROM peers WHERE self = 1 AND kind = 'user' AND id != 0 LIMIT 1), ?)
WHERE (SELECT COUNT(*) FROM peers WHERE self = 1 AND kind = 'user' AND id != 0) <= 1
ON CONFLICT(k) DO NOTHING`, key, want); err != nil {
		return false, err
	}
	var got string
	err := s.db.QueryRow(`SELECT v FROM kv WHERE k = ?`, key).Scan(&got)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrAmbiguousProfile
	}
	return got == want, err
}
