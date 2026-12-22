package store

import "fmt"

// VaultIndexStats describes only the current rows in one peer's Vault index.
// It does not estimate the peer's complete history or the bytes on disk.
type VaultIndexStats struct {
	IndexedPosts        int64 `json:"indexed_posts"`
	IndexedVariants     int64 `json:"indexed_variants"`
	KnownBytes          int64 `json:"known_bytes"`
	UnknownSizeVariants int64 `json:"unknown_size_variants"`
	ScanCompleted       bool  `json:"scan_completed"`
}

// The existing unique (peer_key, msg_id, quality) index lets SQLite group
// one peer's rows by post in index order, without a distinct-count sort.
// A variant is one index row; reposts are not deduplicated by document ID.
// Read the completion bit in the same statement as the counts to keep them
// on one snapshot. Completion records a finished scan, not complete history.
const vaultIndexStatsSQL = `
SELECT COUNT(*), COALESCE(SUM(variants), 0),
       COALESCE(SUM(known_bytes), 0), COALESCE(SUM(unknown_sizes), 0),
       EXISTS (SELECT 1 FROM vault_scans WHERE peer_key = ?1 AND complete = 1)
FROM (
  SELECT COUNT(*) AS variants,
         SUM(CASE WHEN size > 0 THEN size ELSE 0 END) AS known_bytes,
         COUNT(CASE WHEN size <= 0 THEN 1 END) AS unknown_sizes
  FROM vault_items
  WHERE peer_key = ?1
  GROUP BY msg_id
)`

// VaultIndexStatsOf reads a summary of one peer in this account's store. Sizes
// not recorded as positive are counted separately, so KnownBytes is not a
// claim that all indexed variants have known sizes.
func (s *Store) VaultIndexStatsOf(peerKey string) (VaultIndexStats, error) {
	var stats VaultIndexStats
	err := s.db.QueryRow(vaultIndexStatsSQL, peerKey).Scan(
		&stats.IndexedPosts, &stats.IndexedVariants, &stats.KnownBytes, &stats.UnknownSizeVariants, &stats.ScanCompleted,
	)
	if err != nil {
		return VaultIndexStats{}, fmt.Errorf("read vault index stats: %w", err)
	}
	return stats, nil
}
