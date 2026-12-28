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

// The incident this exists for: a store that asks for WAL and is refused. A
// read-only handle cannot change the journal mode, so the request fails and the
// database keeps its rollback journal - the app has to report that rather than
// assume its request was honoured.
func TestJournalModeReportsARefusedRequest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "refused.db")
	first, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(DELETE)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.Exec(`CREATE TABLE t (x INTEGER)`); err != nil {
		t.Fatal(err)
	}
	first.Close()

	// Asks for WAL, cannot have it: the file is opened read-only.
	ro, err := sql.Open("sqlite", "file:"+path+"?mode=ro&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	// The driver refuses the pragma on a handle that cannot take it, so the
	// read comes back as unknown rather than as the mode the connection asked
	// for. What must never happen is the store claiming wal on the strength of
	// its own request - that is the assumption this exists to remove.
	got := readJournalMode(ro)
	if got == "wal" {
		t.Fatalf("readJournalMode = %q for a handle that cannot be in wal mode", got)
	}
	switch got {
	case "rollback", "off", "memory", "other", "unknown":
	default:
		t.Fatalf("readJournalMode = %q, which is outside the closed set", got)
	}
}

// Every mode SQLite can report is named, and only the rollback family carries
// the consequence: "off" is not a rollback journal and must not be described as
// one, and an unknown mode must not be described as anything.
func TestJournalModeMappingIsClosed(t *testing.T) {
	for raw, want := range map[string]string{
		"wal": "wal", "WAL": "wal",
		"delete": "rollback", "truncate": "rollback", "persist": "rollback",
		"off": "off", "memory": "memory", "": "unknown", "something-new": "other",
	} {
		if got := journalModeName(raw); got != want {
			t.Fatalf("journalModeName(%q) = %q, want %q", raw, got, want)
		}
	}
}
