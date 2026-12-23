package store

import "testing"

func TestWipeAccountRemovesStandInMarkersAndVaultScanCursors(t *testing.T) {
	st := openTest(t)
	for _, id := range []int{0, 41} {
		if err := st.RecordStandInRemoval("user:4", "private caption", 1000, id); err != nil {
			t.Fatal(err)
		}
	}
	cursors := []string{"vault-scan-cursor:channel:9", "vault-scan-cursor:channel:10"}
	for _, key := range cursors {
		if err := st.PutKV(key, "201:0:300"); err != nil {
			t.Fatal(err)
		}
	}
	// A similar key is not part of the cursor namespace. Keep both controls.
	keep := []string{"device-preference", "vault-scan-cursorx:channel:9"}
	for _, key := range keep {
		if err := st.PutKV(key, "keep"); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.WipeAccount(); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM stand_in_removals`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("sign-out retained %d removal markers: %v", n, err)
	}
	for _, key := range cursors {
		if v, ok := st.GetKV(key); ok {
			t.Fatalf("sign-out retained cursor %s: %q", key, v)
		}
	}
	for _, key := range keep {
		if got, ok := st.GetKV(key); !ok || got != "keep" {
			t.Fatalf("unrelated key %s was changed: %q", key, got)
		}
	}
	// The same peer/id in a newly signed-in account cannot be suppressed.
	if removed, err := st.TakeStandInRemoval("user:4", 41); err != nil || removed {
		t.Fatalf("a removed account's marker matched a new copy: %t %v", removed, err)
	}
}

func TestWipeAccountRollsBackIfCursorRemovalFails(t *testing.T) {
	st := openTest(t)
	if err := st.RecordStandInRemoval("user:4", "private caption", 1000, 41); err != nil {
		t.Fatal(err)
	}
	const key = "vault-scan-cursor:channel:9"
	if err := st.PutKV(key, "201:0:300"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.db.Exec(`CREATE TRIGGER stop_cursor_wipe BEFORE DELETE ON kv
WHEN OLD.k GLOB 'vault-scan-cursor:*'
BEGIN SELECT RAISE(ABORT, 'fixture wipe failure'); END;`); err != nil {
		t.Fatal(err)
	}
	if err := st.WipeAccount(); err == nil {
		t.Fatal("a failed cursor wipe reported success")
	}
	var n int
	if err := st.db.QueryRow(`SELECT COUNT(*) FROM stand_in_removals`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("the earlier table delete was not rolled back: %d %v", n, err)
	}
	if v, ok := st.GetKV(key); !ok || v != "201:0:300" {
		t.Fatalf("the failed wipe changed the cursor: %q", v)
	}
}
