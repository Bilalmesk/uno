package store

import (
	"testing"
)

func enqueue(t *testing.T, st *Store, d Download) int64 {
	t.Helper()
	id, err := st.EnqueueDownload(d)
	if err != nil {
		t.Fatalf("enqueue %s/%s: %v", d.MediaID, d.Variant, err)
	}
	return id
}

// The queue hands out the most important file first, and the oldest within the
// same importance, so a vault download of a whole season runs in order.
func TestQueueClaimsHighestPriorityThenOldest(t *testing.T) {
	st := openTest(t)
	low := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "720p", Priority: 0})
	high := enqueue(t, st, Download{MediaID: "chat:1|11", Variant: "1080p", Priority: 5})
	mid := enqueue(t, st, Download{MediaID: "chat:1|12", Variant: "1080p", Priority: 1})

	for _, want := range []int64{high, mid, low} {
		d, ok, err := st.ClaimNextDownload(1000)
		if err != nil || !ok {
			t.Fatalf("claim: ok=%v err=%v", ok, err)
		}
		if d.ID != want {
			t.Fatalf("claimed download %d, want %d", d.ID, want)
		}
	}
	if _, ok, _ := st.ClaimNextDownload(1000); ok {
		t.Fatal("an empty queue still handed out a file")
	}
}

// One media item at two qualities is two downloads; the same one twice is one.
func TestTheSameVariantIsNeverQueuedTwice(t *testing.T) {
	st := openTest(t)
	first := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 900})
	again := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 900})
	if first != again {
		t.Fatalf("the same file queued twice: %d and %d", first, again)
	}
	other := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "720p", Size: 400})
	if other == first {
		t.Fatal("two quality variants share one row")
	}
	all, err := st.Downloads()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(all) != 2 {
		t.Fatalf("%d rows in the queue, want 2", len(all))
	}
}

// A restart resumes: the offset that was reached stays, and a re-queue does not
// reset it.
func TestProgressSurvivesARequeue(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 1000})
	d, ok, _ := st.ClaimNextDownload(1000)
	if !ok || d.ID != id {
		t.Fatalf("claim: ok=%v id=%d", ok, d.ID)
	}
	if err := st.SetDownloadProgress(id, 512); err != nil {
		t.Fatalf("progress: %v", err)
	}
	if err := st.SetDownloadState(id, DownloadFailed, "flood wait", 0); err != nil {
		t.Fatalf("state: %v", err)
	}
	enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 1000})
	got, ok, _ := st.GetDownload(id)
	if !ok {
		t.Fatal("the row disappeared")
	}
	if got.Offset != 512 {
		t.Fatalf("offset is %d after a re-queue, want 512: a restart would start over", got.Offset)
	}
	if got.State != DownloadQueued {
		t.Fatalf("state is %q after a re-queue, want queued", got.State)
	}
}

// A finished file stays finished when it is queued again: pressing download
// twice must not download twice.
func TestAFinishedDownloadIsNotQueuedAgain(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 1000})
	if _, _, err := st.ClaimNextDownload(1000); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if err := st.SetDownloadState(id, DownloadDone, "", 0); err != nil {
		t.Fatalf("state: %v", err)
	}
	enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 1000})
	got, _, _ := st.GetDownload(id)
	if got.State != DownloadDone {
		t.Fatalf("state is %q after re-queueing a finished file, want done", got.State)
	}
	if _, ok, _ := st.ClaimNextDownload(2000); ok {
		t.Fatal("a finished file was handed out again")
	}
}

// A failure carries the time it may be retried, and the queue respects it
// instead of hammering Telegram.
func TestAFailedDownloadWaitsForItsRetryTime(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p"})
	if _, _, err := st.ClaimNextDownload(1000); err != nil {
		t.Fatalf("claim: %v", err)
	}
	if err := st.SetDownloadState(id, DownloadFailed, "flood wait 30s", 1030); err != nil {
		t.Fatalf("state: %v", err)
	}
	if _, ok, _ := st.ClaimNextDownload(1029); ok {
		t.Fatal("a file was claimed before its retry time")
	}
	d, ok, err := st.ClaimNextDownload(1030)
	if err != nil || !ok || d.ID != id {
		t.Fatalf("claim after retry time: ok=%v err=%v id=%d", ok, err, d.ID)
	}
	if d.Attempts != 2 {
		t.Fatalf("attempts is %d, want 2", d.Attempts)
	}
}

// A crash leaves rows marked running. They have to come back, or they are
// never picked up again.
func TestRunningRowsComeBackAfterACrash(t *testing.T) {
	st := openTest(t)
	enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p"})
	if _, ok, _ := st.ClaimNextDownload(1000); !ok {
		t.Fatal("nothing was claimed")
	}
	n, err := st.RequeueRunning()
	if err != nil {
		t.Fatalf("requeue: %v", err)
	}
	if n != 1 {
		t.Fatalf("requeued %d rows, want 1", n)
	}
	if _, ok, _ := st.ClaimNextDownload(1000); !ok {
		t.Fatal("the file did not come back to the queue")
	}
}

// Two workers must never get the same file.
func TestClaimingTwiceHandsOutTwoDifferentFiles(t *testing.T) {
	st := openTest(t)
	a := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p"})
	b := enqueue(t, st, Download{MediaID: "chat:1|11", Variant: "1080p"})
	first, ok1, _ := st.ClaimNextDownload(1000)
	second, ok2, _ := st.ClaimNextDownload(1000)
	if !ok1 || !ok2 {
		t.Fatalf("claims: %v %v", ok1, ok2)
	}
	if first.ID == second.ID {
		t.Fatalf("both workers got download %d", first.ID)
	}
	if (first.ID != a || second.ID != b) && (first.ID != b || second.ID != a) {
		t.Fatalf("unexpected ids %d and %d", first.ID, second.ID)
	}
}

// The parts already on disk are a bitmap, so a resumed file keeps its
// parallelism: the workers take the holes, not one stream from a byte count.
func TestPartsSurviveARestartAndKeepTheirHoles(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p", Size: 4 * 1024 * 1024})
	if err := st.SetDownloadParts(id, 512*1024, 8); err != nil {
		t.Fatalf("set parts: %v", err)
	}
	// Workers finish out of order, which is the normal case.
	for _, idx := range []int{0, 3, 7} {
		if err := st.MarkDownloadPart(id, idx); err != nil {
			t.Fatalf("mark %d: %v", idx, err)
		}
	}
	partSize, total, done, err := st.DownloadParts(id)
	if err != nil {
		t.Fatalf("parts: %v", err)
	}
	if partSize != 512*1024 || total != 8 {
		t.Fatalf("grid is %d bytes over %d parts", partSize, total)
	}
	want := []bool{true, false, false, true, false, false, false, true}
	for i := range want {
		if done[i] != want[i] {
			t.Fatalf("part %d is %v, want %v (all: %v)", i, done[i], want[i], done)
		}
	}
	if have, _ := st.BytesOnDisk(id); have != 3*512*1024 {
		t.Fatalf("bytes on disk is %d, want %d", have, 3*512*1024)
	}
}

// Setting the same grid again must not wipe the bitmap, and a different grid
// must, because an old bitmap against a new part size means nothing.
func TestPartsGridIsStableUnlessItChanges(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p"})
	if err := st.SetDownloadParts(id, 512*1024, 4); err != nil {
		t.Fatalf("set parts: %v", err)
	}
	if err := st.MarkDownloadPart(id, 1); err != nil {
		t.Fatalf("mark: %v", err)
	}
	if err := st.SetDownloadParts(id, 512*1024, 4); err != nil {
		t.Fatalf("set parts again: %v", err)
	}
	if _, _, done, _ := st.DownloadParts(id); !done[1] {
		t.Fatal("setting the same grid cleared the bitmap")
	}
	if err := st.SetDownloadParts(id, 1024*1024, 2); err != nil {
		t.Fatalf("set new grid: %v", err)
	}
	if _, _, done, _ := st.DownloadParts(id); done[1] {
		t.Fatal("a new grid kept the old bitmap")
	}
}

// A part index outside the grid is a bug in the caller, not something to store.
func TestMarkingAPartOutsideTheGridIsRefused(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p"})
	if err := st.SetDownloadParts(id, 512*1024, 2); err != nil {
		t.Fatalf("set parts: %v", err)
	}
	if err := st.MarkDownloadPart(id, 2); err == nil {
		t.Fatal("part 2 of a two-part file was accepted")
	}
	if err := st.MarkDownloadPart(id, -1); err == nil {
		t.Fatal("part -1 was accepted")
	}
}

// A paused file is a decision, not a delay: the queue must not pick it up
// again until it is resumed, or a pause would last until the next tick.
func TestAPausedDownloadIsNotPickedUpAgain(t *testing.T) {
	st := openTest(t)
	id := enqueue(t, st, Download{MediaID: "chat:1|10", Variant: "1080p"})
	if _, ok, _ := st.ClaimNextDownload(1000); !ok {
		t.Fatal("nothing was claimed")
	}
	if err := st.PauseDownload(id); err != nil {
		t.Fatalf("pause: %v", err)
	}
	if d, ok, _ := st.ClaimNextDownload(2000); ok {
		t.Fatalf("a paused file was claimed again: %+v", d)
	}
	if err := st.ResumeDownload(id); err != nil {
		t.Fatalf("resume: %v", err)
	}
	if d, ok, _ := st.ClaimNextDownload(3000); !ok || d.ID != id {
		t.Fatalf("after resuming, the file was not handed out: ok=%v id=%d", ok, d.ID)
	}
}

// Terminal failure uses retry_at=0. It must not block the next download.
func TestTerminalDownloadFailureWaitsForManualRetry(t *testing.T) {
	st := openTest(t)
	dl := Download{MediaID: "chat:1|10", Variant: "720p", Priority: 5}
	failed := enqueue(t, st, dl)
	next := enqueue(t, st, Download{MediaID: "chat:1|11", Variant: "720p"})
	if d, ok, err := st.ClaimNextDownload(1000); err != nil || !ok || d.ID != failed {
		t.Fatalf("first claim: %+v, %v, %v", d, ok, err)
	}
	if err := st.SetDownloadProgress(failed, 512); err != nil {
		t.Fatal(err)
	}
	if err := st.SetDownloadState(failed, DownloadFailed, "retry budget exhausted", 0); err != nil {
		t.Fatal(err)
	}
	if d, ok, err := st.ClaimNextDownload(2000); err != nil || !ok || d.ID != next {
		t.Fatalf("terminal failure blocked the rest of the queue: %+v, %v, %v", d, ok, err)
	}
	if _, ok, err := st.ClaimNextDownload(3000); err != nil || ok {
		t.Fatalf("terminal failure was claimed again: ok=%v err=%v", ok, err)
	}
	if id := enqueue(t, st, dl); id != failed {
		t.Fatalf("manual retry created a new row: %d", id)
	}
	d, ok, err := st.ClaimNextDownload(4000)
	if err != nil || !ok || d.ID != failed || d.Attempts != 1 || d.Offset != 512 {
		t.Fatalf("manual retry did not reset attempts and preserve progress: %+v, %v, %v", d, ok, err)
	}
}
