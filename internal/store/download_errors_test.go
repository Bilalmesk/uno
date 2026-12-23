package store

import (
	"strings"
	"testing"
)

// A read that failed is not a download that does not exist. Every error used to
// come back as the same false, so a closed database looked like an empty queue
// and the caller had nothing to report.
func TestAReadThatFailsIsNotAMissingDownload(t *testing.T) {
	st := openTest(t)

	// A row that is not there is the one answer that really is "no".
	if _, ok, err := st.GetDownload(404); ok || err != nil {
		t.Fatalf("a missing download answered ok=%v err=%v", ok, err)
	}

	// A database that cannot answer must say so.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	_, ok, err := st.GetDownload(1)
	if ok {
		t.Fatal("a failed read reported that the download exists")
	}
	if err == nil {
		t.Fatal("a failed read was reported as a missing download")
	}
	if !strings.Contains(err.Error(), "read download 1") {
		t.Fatalf("a failed read said %q", err)
	}
}
