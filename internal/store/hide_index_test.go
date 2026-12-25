package store

import (
	"strings"
	"testing"
)

// Every history page asks for this count. The plan must use the sparse index
// even when the peer contains tens of thousands of ordinary messages.
func TestHiddenCountUsesSparsePeerIndex(t *testing.T) {
	st, err := Open(t.TempDir() + "/hide-large.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	const peer = "channel:901"
	const other = "channel:902"
	for _, fixture := range []struct {
		peer string
		n    int
	}{{peer, 50000}, {other, 5000}} {
		_, err := st.db.Exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < ?)
INSERT INTO messages(peer_key,msg_id,ts) SELECT ?,n,n FROM seq`, fixture.n, fixture.peer)
		if err != nil {
			t.Fatal(err)
		}
	}

	// A different peer with the same number is not part of this count.
	hide := func(key string, id int, hidden bool) {
		t.Helper()
		if found, err := st.HideMessage(key, id, hidden); err != nil || !found {
			t.Fatalf("hide=%v peer=%q id=%d: found=%v err=%v", hidden, key, id, found, err)
		}
	}
	count := func(key string, want int) {
		t.Helper()
		if got, err := st.HiddenCount(key); err != nil || got != want {
			t.Fatalf("count peer=%q: got %d want %d err=%v", key, got, want, err)
		}
	}
	hide(other, 1, true)
	count(peer, 0)
	count(other, 1)

	// Assert the actual production query plan, not a machine-dependent timing
	// threshold. Without the migration, the peer's timestamp index is used.
	plan := func() string {
		t.Helper()
		rows, err := st.db.Query(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM messages WHERE peer_key = ? AND hidden = 1`, peer)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var details []string
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			details = append(details, detail)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return strings.Join(details, "; ")
	}
	checkPlan := func() {
		t.Helper()
		if got := plan(); !strings.Contains(got, "messages_hidden_by_peer") || !strings.Contains(got, "COVERING INDEX") {
			t.Fatalf("hidden count does not use sparse covering index: %s", got)
		}
	}
	checkPlan()

	for _, id := range []int{1, 25000, 50000} {
		hide(peer, id, true)
	}
	count(peer, 3)
	checkPlan()
	// Refetch does not clear the local hide or write a second index entry.
	if err := st.UpsertMessage(Message{PeerKey: peer, MsgID: 1, TS: 1, Text: "synthetic refetch"}); err != nil {
		t.Fatal(err)
	}
	count(peer, 3)
	for _, id := range []int{1, 25000, 50000} {
		hide(peer, id, false)
	}
	count(peer, 0)
	count(other, 1)
	checkPlan()
}

// An older database can have messages before it has the hidden column. The
// index must be installed after the column migration, preserving all rows.
func TestHiddenCountIndexAfterLegacyMigration(t *testing.T) {
	path := t.TempDir() + "/legacy.db"
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`INSERT INTO messages(peer_key,msg_id,text) VALUES ('channel:901',1,'synthetic original')`); err != nil {
		st.Close()
		t.Fatal(err)
	}
	// Reconstruct precisely the pre-hide schema feature, without removing
	// the existing row, its primary key, or unrelated migrations.
	if _, err := st.db.Exec(`DROP INDEX IF EXISTS messages_hidden_by_peer; ALTER TABLE messages DROP COLUMN hidden`); err != nil {
		st.Close()
		t.Fatal(err)
	}
	st.Close()

	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := st.GetMessage("channel:901", 1); err != nil || got.Hidden || got.Text != "synthetic original" {
		st.Close()
		t.Fatalf("legacy row changed: %+v err=%v", got, err)
	}
	if n, err := st.HiddenCount("channel:901"); err != nil || n != 0 {
		st.Close()
		t.Fatalf("legacy count %d: %v", n, err)
	}
	var exists int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='messages_hidden_by_peer'`).Scan(&exists); err != nil || exists != 1 {
		st.Close()
		t.Fatalf("legacy migration did not install sparse index: %d err=%v", exists, err)
	}
	if found, err := st.HideMessage("channel:901", 1, true); err != nil || !found {
		st.Close()
		t.Fatalf("hide migrated row: %v %v", found, err)
	}
	st.Close()

	// Reopening is idempotent; the row and hide survive, and the query uses
	// the same index without rebuilding user data.
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if got, err := st.GetMessage("channel:901", 1); err != nil || !got.Hidden || got.Text != "synthetic original" {
		t.Fatalf("hidden migrated row changed: %+v err=%v", got, err)
	}
	if n, err := st.HiddenCount("channel:901"); err != nil || n != 1 {
		t.Fatalf("reopened count %d: %v", n, err)
	}
}
