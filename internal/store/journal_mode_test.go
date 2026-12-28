package store

import (
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

// A store opened the way the app opens it is in WAL, and says so. The app asks
// for WAL in the connection string, so this also proves the ask takes on a
// normal filesystem - the case where it does not is the next test.
func TestJournalModeIsReported(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if got := st.JournalMode(); got != "wal" {
		t.Fatalf("JournalMode = %q, want wal", got)
	}
}

// The case that made tonight a screenshot: SQLite can refuse WAL - a synced or
// redirected folder is the usual reason - and then the app has to say
// "rollback" rather than assume its request was honoured.
func TestJournalModeNamesRollback(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rollback.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(DELETE)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE t (x INTEGER)`); err != nil {
		t.Fatal(err)
	}
	if got := readJournalMode(db); got != "rollback" {
		t.Fatalf("readJournalMode = %q, want rollback", got)
	}
}
