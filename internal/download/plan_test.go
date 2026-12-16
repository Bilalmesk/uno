package download

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestGridDividesAFileIntoParts(t *testing.T) {
	partSize, total, err := Grid(4 * 1024 * 1024)
	if err != nil {
		t.Fatalf("grid: %v", err)
	}
	if partSize != PartSize || total != 8 {
		t.Fatalf("4 MB is %d bytes over %d parts, want %d over 8", partSize, total, PartSize)
	}
	// The last part of an odd size is short, and TrimmedPart says by how much.
	_, total, _ = Grid(4*1024*1024 + 1)
	last := TrimmedPart(Part{Index: total - 1, Offset: int64(total-1) * PartSize, Length: PartSize}, 4*1024*1024+1)
	if last.Length != 1 {
		t.Fatalf("the final part is %d bytes, want 1", last.Length)
	}
	if _, _, err := Grid(0); err == nil {
		t.Fatal("a zero-byte file was given parts")
	}
}

// The whole point of the bitmap: a resumed download asks for the holes, so it
// stays parallel instead of falling back to one stream.
func TestNextPartsAsksForTheHoles(t *testing.T) {
	done := []bool{true, false, true, false, false, true}
	got := NextParts(PartSize, 6, done, 3)
	if len(got) != 3 {
		t.Fatalf("asked for %d parts, want 3", len(got))
	}
	for i, want := range []int{1, 3, 4} {
		if got[i].Index != want {
			t.Fatalf("part %d is index %d, want %d", i, got[i].Index, want)
		}
		if got[i].Offset != int64(want)*PartSize {
			t.Fatalf("index %d is at offset %d, want %d", want, got[i].Offset, int64(want)*PartSize)
		}
	}
	if again := NextParts(PartSize, 6, []bool{true, true, true, true, true, true}, 3); len(again) != 0 {
		t.Fatalf("a finished file asked for %d more parts", len(again))
	}
}

// Telegram rejects a read that is not 4 KB aligned or that crosses 1 MB.
func TestAlignFollowsTelegramsRules(t *testing.T) {
	cases := []struct {
		offset, length   int64
		wantOff, wantLen int64
	}{
		{0, 1000, 0, 4096},                               // short read rounds up
		{1000, 4096, 0, 4096 + 4096},                     // offset rounds down, so the length grows
		{700 * 1024, 512 * 1024, 700 * 1024, 324 * 1024}, // stops at the 1 MB window
		{1024 * 1024, 4096, 1024 * 1024, 4096},
		{0, 0, 0, 0},
	}
	for _, c := range cases {
		off, length := Align(c.offset, c.length)
		if off != c.wantOff || length != c.wantLen {
			t.Fatalf("Align(%d, %d) = (%d, %d), want (%d, %d)", c.offset, c.length, off, length, c.wantOff, c.wantLen)
		}
		if off%4096 != 0 || length%4096 != 0 {
			t.Fatalf("Align(%d, %d) is not 4 KB aligned: (%d, %d)", c.offset, c.length, off, length)
		}
		if off/Window != (off+length-1)/Window && length > 0 {
			t.Fatalf("Align(%d, %d) straddles a 1 MB window: (%d, %d)", c.offset, c.length, off, length)
		}
	}
}

// One pause for every stream, and it survives a restart.
func TestGateHoldsEveryStreamForTheSamePause(t *testing.T) {
	var g Gate
	if !g.Wait(nil) {
		t.Fatal("an empty gate blocked")
	}
	g.Note(120*time.Millisecond, "flood wait 1s")
	start := time.Now()
	if !g.Wait(nil) {
		t.Fatal("the gate refused to wait")
	}
	if elapsed := time.Since(start); elapsed < 100*time.Millisecond {
		t.Fatalf("waited %s, which is less than the pause", elapsed)
	}
	until, reason := g.Until()
	if reason == "" || until.IsZero() {
		t.Fatalf("the gate kept no record of the pause: %v %q", until, reason)
	}
	// A restart reads the pause back and honours it.
	var restored Gate
	restored.Restore(time.Now().Add(80*time.Millisecond), "flood wait 1s")
	start = time.Now()
	restored.Wait(nil)
	if elapsed := time.Since(start); elapsed < 50*time.Millisecond {
		t.Fatalf("a restored pause of 80ms was waited out in %s", elapsed)
	}
}

// A cancel during a long pause must be noticed quickly, not after the whole
// throttle.
func TestGateNoticesACancelDuringAPause(t *testing.T) {
	var g Gate
	g.Note(5*time.Second, "flood wait 5s")
	start := time.Now()
	var cancelled atomic.Bool
	go func() { time.Sleep(120 * time.Millisecond); cancelled.Store(true) }()
	if g.Wait(func() bool { return cancelled.Load() }) {
		t.Fatal("the wait finished even though it was cancelled")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("the cancel took %s to notice", elapsed)
	}
}

func TestParallelOnlyForBigFiles(t *testing.T) {
	if n := Parallel(5*1024*1024, 8); n != 1 {
		t.Fatalf("a 5 MB file asked for %d streams, want 1", n)
	}
	if n := Parallel(200*1024*1024, 8); n != MaxParallel {
		t.Fatalf("a 200 MB file asked for %d streams, want %d", n, MaxParallel)
	}
	if n := Parallel(200*1024*1024, 2); n != 2 {
		t.Fatalf("with a ceiling of 2 it asked for %d", n)
	}
}
