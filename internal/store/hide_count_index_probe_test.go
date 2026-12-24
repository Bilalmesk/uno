package store

import (
	"strings"
	"testing"
	"time"
)

// Proof only: compare the actual production count query on the exact merged
// schema, before/after an isolated suggested partial index. No product change.
func TestHiddenCountSparseIndexProof(t *testing.T) {
	st, err := Open(t.TempDir()+"/hide-large.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const peer = "channel:901"
	const other = "channel:902"
	for _, fixture := range []struct {
		peer string
		n int
	}{{peer, 50000}, {other, 5000}} {
		_, err = st.db.Exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < ?)
INSERT INTO messages(peer_key,msg_id,ts) SELECT ?,n,n FROM seq`, fixture.n, fixture.peer)
		if err != nil {
			t.Fatal(err)
		}
	}
	if found, err := st.HideMessage(other, 1, true); err != nil || !found {
		t.Fatalf("other peer hide: %v %v", found, err)
	}
	plan := func() string {
		t.Helper()
		rows, err := st.db.Query("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM messages WHERE peer_key = ? AND hidden = 1", peer)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var result []string
		for rows.Next() {
			var id,p,n int
			var detail string
			if err := rows.Scan(&id,&p,&n,&detail); err != nil {
				t.Fatal(err)
			}
			result = append(result, detail)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return strings.Join(result, "; ")
	}
	measure := func(want int) time.Duration {
		t.Helper()
		start := time.Now()
		for i:=0; i<50; i++ {
			got, err := st.HiddenCount(peer)
			if err != nil || got != want {
				t.Fatalf("count: got %d want %d err %v", got,want,err)
			}
		}
		return time.Since(start)
	}
	basePlan := plan()
	baseZero := measure(0)
	for _, id := range []int{1,25000,50000} {
		if found, err := st.HideMessage(peer,id,true); err != nil || !found {
			t.Fatalf("same peer: %v %v",found,err)
		}
	}
	baseSparse := measure(3)
	const index = "messages_hidden_by_peer"
	if _, err := st.db.Exec("CREATE INDEX "+index+" ON messages(peer_key) WHERE hidden = 1"); err != nil {
		t.Fatal(err)
	}
	newPlan := plan()
	newSparse := measure(3)
	for _, id := range []int{1,25000,50000} {
		if found, err := st.HideMessage(peer,id,false); err != nil || !found {
			t.Fatalf("unhide: %v %v",found,err)
		}
	}
	newZero := measure(0)
	if n, err := st.HiddenCount(other); err != nil || n != 1 {
		t.Fatalf("other peer count %d: %v",n,err)
	}
	if strings.Contains(basePlan,index) || !strings.Contains(newPlan,index) {
		t.Fatalf("unexpected base/partial query plan: %q vs %q",basePlan,newPlan)
	}
	t.Logf("BASE plan=%s zero50=%s sparse50=%s",basePlan,baseZero,baseSparse)
	t.Logf("PARTIAL plan=%s zero50=%s sparse50=%s",newPlan,newZero,newSparse)
	// The index retains only hidden rows; verify it does not invent a hidden
	// row on re-fetch and the existing product count still reports exact truth.
	if err := st.UpsertMessage(Message{PeerKey:peer,MsgID:1,Text:"synthetic refetch"}); err != nil {
		t.Fatal(err)
	}
	if n, err := st.HiddenCount(peer); err != nil || n != 0 {
		t.Fatalf("refetch count=%d err=%v",n,err)
	}
}

func TestHiddenCountOldCacheMigrationHookProof(t *testing.T) {
	path := t.TempDir()+"/old.db"
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec("INSERT INTO messages(peer_key,msg_id) VALUES ('channel:901',1)"); err != nil {
		t.Fatal(err)
	}
	// Simulate a pre-hide cache by removing precisely the new column. The
	// existing store migration must restore it before an index can be made.
	if _, err := st.db.Exec("ALTER TABLE messages DROP COLUMN hidden"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec("CREATE INDEX messages_hidden_by_peer ON messages(peer_key) WHERE hidden = 1"); err == nil {
		t.Fatal("index creation unexpectedly worked before legacy column exists")
	}
	st.Close()
	st, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.db.Exec("CREATE INDEX IF NOT EXISTS messages_hidden_by_peer ON messages(peer_key) WHERE hidden = 1"); err != nil {
		t.Fatal(err)
	}
	if n, err := st.HiddenCount("channel:901"); err != nil || n != 0 {
		t.Fatalf("migrated count %d: %v",n,err)
	}
	if ok,err := st.HideMessage("channel:901",1,true); err != nil || !ok {
		t.Fatalf("hide migrated row %v: %v",ok,err)
	}
	if n,err := st.HiddenCount("channel:901"); err != nil || n != 1 {
		t.Fatalf("migrated hidden count %d: %v",n,err)
	}
}
