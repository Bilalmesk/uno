package store

// VaultChannel is one channel the account has joined, with what its Vault index
// holds and whether a scan ever finished for it.
//
// The counts come from the same rows VaultIndexStatsOf reads, so a channel
// listed here and that channel's own panel cannot disagree. ScanCompleted and
// ScannedAt are separate fields rather than one "last scan" number: a channel
// with no scan has no date at all, and a date of zero must never be read as
// "scanned at the epoch".
type VaultChannel struct {
	PeerKey             string `json:"peer_key"`
	Title               string `json:"title"`
	Username            string `json:"username"`
	IndexedPosts        int64  `json:"indexed_posts"`
	IndexedVariants     int64  `json:"indexed_variants"`
	KnownBytes          int64  `json:"known_bytes"`
	UnknownSizeVariants int64  `json:"unknown_size_variants"`
	ScanCompleted       bool   `json:"scan_completed"`
	ScannedAt           int64  `json:"scanned_at"`
}

// One statement, so every channel is read from one snapshot: a channel cannot
// appear with counts from before a scan and a completion bit from after it.
//
// Every joined channel is listed, including the ones with nothing indexed, so
// the screen can say "no scan has finished" instead of leaving a channel out and
// letting silence mean both "never scanned" and "not a channel".
//
// Joined means it is in the chat list (dialogs), which is the account's own
// record of what it is in: a channel previewed from a link has a peer row and
// no dialog row, and listing it would promise a scan of something the account
// has not joined. The one exception is a channel the index still holds rows for
// or a scan record of: leaving a chat does not make what was indexed there
// disappear, so hiding it would hide real data.
//
// The per-post rollup is the same shape as vaultIndexStatsSQL: a variant is one
// index row, sizes not recorded as positive are counted apart, and the
// (peer_key, msg_id, quality) unique index serves the grouping.
const vaultChannelsSQL = `
SELECT p.key, p.title, p.username,
       COALESCE(i.posts, 0), COALESCE(i.variants, 0),
       COALESCE(i.known_bytes, 0), COALESCE(i.unknown_sizes, 0),
       COALESCE(s.complete, 0), COALESCE(s.scanned_at, 0)
FROM peers AS p
LEFT JOIN (
  SELECT peer_key, COUNT(*) AS posts, SUM(variants) AS variants,
         SUM(known_bytes) AS known_bytes, SUM(unknown_sizes) AS unknown_sizes
  FROM (
    SELECT peer_key, msg_id, COUNT(*) AS variants,
           SUM(CASE WHEN size > 0 THEN size ELSE 0 END) AS known_bytes,
           COUNT(CASE WHEN size <= 0 THEN 1 END) AS unknown_sizes
    FROM vault_items
    GROUP BY peer_key, msg_id
  )
  GROUP BY peer_key
) AS i ON i.peer_key = p.key
LEFT JOIN vault_scans AS s ON s.peer_key = p.key
WHERE p.kind IN ('channel', 'chat') AND p.is_deleted = 0
  AND (i.peer_key IS NOT NULL OR s.peer_key IS NOT NULL
       OR EXISTS (SELECT 1 FROM dialogs AS d WHERE d.peer_key = p.key))
ORDER BY COALESCE(i.posts, 0) DESC, p.title COLLATE NOCASE, p.key`

// VaultChannels lists every channel and group in this account with its index
// counts and scan state. One channel's own figures still come from
// VaultIndexStatsOf; this is the same question asked of all of them at once.
func (s *Store) VaultChannels() ([]VaultChannel, error) {
	rows, err := s.db.Query(vaultChannelsSQL)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	channels := []VaultChannel{}
	for rows.Next() {
		var c VaultChannel
		if err := rows.Scan(&c.PeerKey, &c.Title, &c.Username,
			&c.IndexedPosts, &c.IndexedVariants, &c.KnownBytes, &c.UnknownSizeVariants,
			&c.ScanCompleted, &c.ScannedAt); err != nil {
			return nil, err
		}
		channels = append(channels, c)
	}
	return channels, rows.Err()
}
