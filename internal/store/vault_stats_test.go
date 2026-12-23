package store

import (
	"strings"
	"testing"
)

func TestVaultIndexStatsOfCountsCurrentRowsOnly(t *testing.T) {
	st, otherAccount := openTest(t), openTest(t)
	const home, otherPeer = "channel:9", "channel:10"
	check := func(st *Store, peer string, want VaultIndexStats) {
		t.Helper()
		got, err := st.VaultIndexStatsOf(peer)
		if err != nil || got != want {
			t.Fatalf("stats for %s: got %+v, err %v; want %+v", peer, got, err, want)
		}
	}
	put := func(st *Store, peer string, msgID int, quality string, fileID, size int64) {
		t.Helper()
		if err := st.PutVaultItem(VaultItem{
			PeerKey: peer, MsgID: msgID, Quality: quality, FileID: fileID, Size: size,
		}); err != nil {
			t.Fatal(err)
		}
	}

	check(st, home, VaultIndexStats{})
	put(st, home, 100, "1080p", 500, 80)
	put(st, home, 100, "720p", 501, 40)
	put(st, home, 101, "1080p", 502, 0)
	put(st, home, 102, "720p", 503, -1)
	put(st, otherPeer, 100, "1080p", 500, 9000)
	put(otherAccount, home, 100, "1080p", 500, 8000)

	check(st, home, VaultIndexStats{IndexedPosts: 3, IndexedVariants: 4, KnownBytes: 120, UnknownSizeVariants: 2})
	check(st, otherPeer, VaultIndexStats{IndexedPosts: 1, IndexedVariants: 1, KnownBytes: 9000})
	check(otherAccount, home, VaultIndexStats{IndexedPosts: 1, IndexedVariants: 1, KnownBytes: 8000})
	check(st, "channel:404", VaultIndexStats{})

	// Rescanning one exact key replaces its recorded size and does not inflate
	// the row or post counts. Unknown sizes can become known on a later scan.
	put(st, home, 100, "1080p", 500, 80)
	put(st, home, 101, "1080p", 502, 65)
	check(st, home, VaultIndexStats{IndexedPosts: 3, IndexedVariants: 4, KnownBytes: 185, UnknownSizeVariants: 1})
}

func TestVaultIndexStatsQueryUsesPeerIndex(t *testing.T) {
	st := openTest(t)
	rows, err := st.db.Query("EXPLAIN QUERY PLAN "+vaultIndexStatsSQL, "channel:9")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()

	var plan []string
	scoped, tempSort := false, false
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
		tempSort = tempSort || strings.Contains(detail, "USE TEMP B-TREE")
		if strings.Contains(detail, "SEARCH vault_items USING INDEX") && strings.Contains(detail, "(peer_key=?)") {
			scoped = true
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !scoped || tempSort {
		t.Fatalf("expected an indexed lookup bounded by peer key without a temp sort, got %q", plan)
	}
}

func TestVaultIndexStatsDistinguishesScanCompletion(t *testing.T) {
	st := openTest(t)
	const peer, other = "channel:9", "channel:10"
	check := func(want VaultIndexStats) {
		t.Helper()
		got, err := st.VaultIndexStatsOf(peer)
		if err != nil || got != want {
			t.Fatalf("stats for %s: got %+v, err %v; want %+v", peer, got, err, want)
		}
	}
	if err := st.FinishVaultScan(other, 7, 0, "vault-scan-cursor:"+other); err != nil {
		t.Fatal(err)
	}
	check(VaultIndexStats{}) // another peer's completed scan does not count
	if err := st.PutVaultItem(VaultItem{PeerKey: peer, MsgID: 1, Size: 5}); err != nil {
		t.Fatal(err)
	}
	// A scan that has indexed rows but has not finished. Nothing writes this
	// state any more - a scan either commits its watermark and completes, or
	// writes no watermark at all - so it is created directly.
	if _, err := st.db.Exec(`INSERT INTO vault_scans (peer_key, watermark_id, scanned_at, scanned_rows, complete)
VALUES (?, 0, 0, 0, 0) ON CONFLICT(peer_key) DO UPDATE SET complete = 0`, peer); err != nil {
		t.Fatal(err)
	}
	check(VaultIndexStats{IndexedPosts: 1, IndexedVariants: 1, KnownBytes: 5})
	if _, err := st.db.Exec("DELETE FROM vault_items WHERE peer_key = ?", peer); err != nil {
		t.Fatal(err)
	}
	if err := st.FinishVaultScan(peer, 7, 0, "vault-scan-cursor:"+peer); err != nil {
		t.Fatal(err)
	}
	check(VaultIndexStats{ScanCompleted: true})

	if _, err := st.db.Exec("DROP TABLE vault_scans"); err != nil {
		t.Fatal(err)
	}
	if got, err := st.VaultIndexStatsOf(peer); err == nil {
		t.Fatalf("scan lookup error must not be reported as an unscanned or empty index: %+v", got)
	}
}
