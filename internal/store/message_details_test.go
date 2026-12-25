package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// The details of a forwarded post survive the cache the same way the other
// server counters do: a copy that does not carry them cannot blank what an
// earlier copy reported, and the original's date is learned once and kept.
func TestForwardCountAndOriginDateSurvivePartialCopies(t *testing.T) {
	// A cache written before these columns existed has neither.
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(schema + `INSERT INTO messages(peer_key,msg_id,sender_key,text) VALUES('channel:10',7,'channel:10','forwarded post')`); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	old, err := st.GetMessage("channel:10", 7)
	if err != nil || old.Forwards != 0 || old.FwdDate != 0 {
		t.Fatalf("legacy row details: %+v, %v", old, err)
	}

	// The history copy knows both: the count and when the original was posted.
	old.Forwarded = true
	old.Forwards = 41
	old.FwdDate = 1765000000
	if err := st.UpsertMessage(old); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetMessage("channel:10", 7)
	if err != nil || got.Forwards != 41 || got.FwdDate != 1765000000 {
		t.Fatalf("stored details: %+v, %v", got, err)
	}

	// A later copy with neither field must not erase either of them.
	partial := got
	partial.Forwards, partial.FwdDate = 0, 0
	if err := st.UpsertMessage(partial); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 7)
	if err != nil || got.Forwards != 41 || got.FwdDate != 1765000000 {
		t.Fatalf("a partial copy blanked the details: %+v, %v", got, err)
	}

	// The forward count only moves forward; a lower report is not a recount.
	got.Forwards = 30
	if err := st.UpsertMessage(got); err != nil {
		t.Fatal(err)
	}
	got, err = st.GetMessage("channel:10", 7)
	if err != nil || got.Forwards != 41 {
		t.Fatalf("a lower count was taken: %+v, %v", got, err)
	}
}
