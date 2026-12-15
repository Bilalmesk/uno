package store

import "context"

// SupportCounts returns only bounded totals, never account or message rows.
func (s *Store) SupportCounts(ctx context.Context, limit int) (dialogs, peers int, err error) {
	err = s.db.QueryRowContext(ctx,
		`SELECT (SELECT count(*) FROM (SELECT 1 FROM dialogs LIMIT ?)),
		        (SELECT count(*) FROM (SELECT 1 FROM peers LIMIT ?))`, limit, limit,
	).Scan(&dialogs, &peers)
	return
}
