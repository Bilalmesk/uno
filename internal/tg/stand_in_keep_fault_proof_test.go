package tg

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

// A failed delete-mark must not leave the removed message visible without its
// marker. This is an exact-ID synthetic account, not an actual Telegram send.
func TestDroppedKeepMarkFailureRetry(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "uno.db")
	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	m := &Manager{st: st, hub: NewHub()}
	if err := m.SetKeep(ctx, KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	const id = 900
	sm := m.standInMessage(key, 4242, "DUMMY-REMOVED", "", "", 0)
	if err := m.removeStandInHere(key, sm.MsgID); err != nil {
		t.Fatal(err)
	}
	if err := m.onMessageID(ctx, tg.Entities{}, &tg.UpdateMessageID{RandomID: 4242, ID: id}); err != nil {
		t.Fatal(err)
	}
	marker := func() int {
		t.Helper()
		var n int
		if err := db.QueryRow("SELECT count(*) FROM stand_in_removals WHERE peer_key=? AND real_id=?", key, id).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := marker(); n != 1 {
		t.Fatalf("fixture did not reach marker: %d", n)
	}
	if _, err := db.Exec("CREATE TRIGGER fail_mark BEFORE UPDATE OF deleted ON messages WHEN NEW.peer_key='user:8' AND NEW.msg_id=900 AND NEW.deleted=1 BEGIN SELECT RAISE(ABORT,'DUMMY_MARK_FAULT'); END"); err != nil {
		t.Fatal(err)
	}
	msg := &tg.Message{PeerID: &tg.PeerUser{UserID: 8}, ID: id, Date: int(time.Now().Unix()), Out: true, Message: "DUMMY-REMOVED"}
	err = m.onAnyNewMessage(ctx, tg.Entities{}, msg)
	if err == nil {
		t.Fatal("injected mark failure did not reach caller")
	}
	row, readErr := st.GetMessage(key, id)
	left := marker()
	t.Logf("KEEP_FAULT_PARTIAL visible=%t deleted=%t marker=%d err=%v", readErr == nil && !row.Deleted, row.Deleted, left, err)
	if _, err := db.Exec("DROP TRIGGER fail_mark"); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyNewMessage(ctx, tg.Entities{}, msg); err != nil {
		t.Fatal(err)
	}
	retry, retryErr := st.GetMessage(key, id)
	t.Logf("KEEP_FAULT_RETRY exists=%t deleted=%t marker=%d", retryErr == nil, retry.Deleted, marker())
	if (readErr == nil && !row.Deleted) || left != 1 || retryErr != nil || !retry.Deleted {
		t.Fatal("KEEP_FAULT atomic rollback and retry invariant violated")
	}
}

func TestDroppedKeepSpendFailureRetainsDeletionTime(t *testing.T) {
	ctx := context.Background()
	m, st, path := keepManagerAt(t)
	if err := m.SetKeep(ctx, KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	const key = "user:8"
	const id = 930
	msg := removedBeforeItsID(t, m, 4243, id, "DUMMY-SPEND")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TRIGGER fail_spend BEFORE DELETE ON stand_in_removals WHEN OLD.peer_key='user:8' AND OLD.real_id=930 BEGIN SELECT RAISE(ABORT,'DUMMY_SPEND_FAULT'); END"); err != nil {
		t.Fatal(err)
	}
	if err := m.onAnyNewMessage(ctx, tg.Entities{}, msg); err == nil {
		t.Fatal("spend failure not observed")
	}
	before, err := st.GetMessage(key, id)
	if err != nil || !before.Deleted || before.DeletedAt <= 0 {
		t.Fatalf("first commit must be deleted: %+v %v", before, err)
	}
	pending, err := st.HasStandInRemoval(key, id)
	if err != nil || !pending {
		t.Fatalf("failed spend lost marker: %t %v", pending, err)
	}
	if _, err := db.Exec("DROP TRIGGER fail_spend"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(1100 * time.Millisecond)
	if err := m.onAnyNewMessage(ctx, tg.Entities{}, msg); err != nil {
		t.Fatal(err)
	}
	after, err := st.GetMessage(key, id)
	if err != nil || !after.Deleted {
		t.Fatalf("retry reverted deletion: %+v %v", after, err)
	}
	pending, err = st.HasStandInRemoval(key, id)
	if err != nil || pending {
		t.Fatalf("retry did not finish marker: %t %v", pending, err)
	}
	t.Logf("KEEP_SPEND_RETRY deleted=%t marker=%t before=%d after=%d", after.Deleted, pending, before.DeletedAt, after.DeletedAt)
	if before.DeletedAt != after.DeletedAt {
		t.Fatal("KEEP_SPEND deletion time changed on identical retry")
	}
}
