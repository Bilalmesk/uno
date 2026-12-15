package diag

import (
	"sync"
	"testing"
	"time"
)

func TestProfileSupportBoundsValuesAndDropsPriorSessionResults(t *testing.T) {
	var current, other ProfileSupport
	generation := current.Generation()
	for range SupportLimit + 1 {
		current.Record(generation, SupportUpload, SupportOK, "", 1, time.Millisecond, "", 0, "")
		current.Record(generation, SupportUpload, SupportOutcome("untrusted synthetic text"), "9f2c1ab4", 13000000, 2*time.Second, "boom", 0, "PRIVATE_SYNTHETIC_RPC_NAME")
	}
	current.Record(generation, SupportThumbnail, SupportReference, "01ab77cd", 0, 12*time.Second, "FILE_REFERENCE_EXPIRED", 400, "FILE_REFERENCE_EXPIRED")
	first := current.Snapshot()
	if first.Upload.Successes != SupportLimit || first.Upload.Failures != SupportLimit ||
		first.Upload.Last == nil || *first.Upload.Last != (SupportFailure{SupportUnknown, "1s_to_10s", "medium", "9f2c1ab4", 13000000, "boom", 0, ""}) ||
		first.Thumbnail.Last == nil || *first.Thumbnail.Last != (SupportFailure{SupportReference, "10s_or_more", "unknown", "01ab77cd", 0, "FILE_REFERENCE_EXPIRED", 400, "FILE_REFERENCE_EXPIRED"}) {
		t.Fatalf("unbounded or wrongly bucketed support summary: %+v", first)
	}
	first.Upload.Last.Category = SupportOffline
	if snapshot := current.Snapshot(); snapshot.Upload.Last.Category != SupportUnknown {
		t.Fatal("a returned snapshot can edit the collector")
	}
	if snapshot := other.Snapshot(); snapshot != (SupportSnapshot{}) {
		t.Fatal("a second profile inherited the first profile's report")
	}
	current.Clear()
	current.Record(generation, SupportUpload, SupportRefused, "abcdef01", 64000, 0, "refused", 0, "")
	if snapshot := current.Snapshot(); snapshot != (SupportSnapshot{}) {
		t.Fatal("late operation on an old authorization reappeared")
	}
	current.Record(current.Generation(), SupportThumbnail, SupportTimeout, "abcdef02", 0, 0, "timeout", 0, "")
	if snapshot := current.Snapshot(); snapshot.Thumbnail.Failures != 1 {
		t.Fatal("the newest authorization did not accept its own operation")
	}
}

func TestProfileSupportConcurrentSnapshotsAndClear(t *testing.T) {
	var support ProfileSupport
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() {
			for range 64 {
				generation := support.Generation()
				support.Record(generation, SupportUpload, SupportTimeout, "abcdef03", 0, 0, "timeout", 0, "")
				support.Snapshot()
			}
		})
	}
	for range 16 {
		support.Clear()
	}
	wg.Wait()
}
