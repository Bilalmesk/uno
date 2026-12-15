package diag

import (
	"testing"
	"time"
)

func TestRingKeepsOnlyTheLastFiftyWarningsAndErrors(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	for i := 0; i < 70; i++ {
		Errorf("send", "user:1", "failure %d", i)
	}
	got := Entries()
	if len(got) != RingSize {
		t.Fatalf("ring kept %d entries, want %d", len(got), RingSize)
	}
	if got[0].Msg != "failure 20" || got[len(got)-1].Msg != "failure 69" {
		t.Fatalf("ring kept the wrong window: %q .. %q", got[0].Msg, got[len(got)-1].Msg)
	}
	if got[0].Level != "error" || got[0].Op != "send" || got[0].Peer != "user:1" {
		t.Fatalf("entry lost its facts: %+v", got[0])
	}
	if got[0].At.IsZero() {
		t.Fatal("entry has no timestamp")
	}
}

func TestRingKeepsTheDebugStreamOut(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	Add(LevelInfo, "sync", "", "an info line")
	Add(LevelDebug, "sync", "", "a debug line")
	Add(LevelWarn, "sync", "", "a warning")
	if got := Entries(); len(got) != 1 || got[0].Msg != "a warning" {
		t.Fatalf("ring kept %+v, want only the warning", got)
	}
}

func TestLevelDefaultsToErrorsAndWarningsAndCanBeRaised(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	if Current() != LevelWarn {
		t.Fatalf("default level is %s, want warn", Current())
	}
	if Enabled(LevelInfo) || Enabled(LevelDebug) {
		t.Fatal("info and debug are on by default, which buries the warnings")
	}
	if !Enabled(LevelWarn) || !Enabled(LevelError) {
		t.Fatal("warnings and errors are off by default")
	}
	SetLevel(LevelDebug)
	if !Enabled(LevelDebug) {
		t.Fatal("debug stays off after the level was raised")
	}
	if _, err := ParseLevel("loud"); err == nil {
		t.Fatal("an unknown level was accepted")
	}
	for name, want := range map[string]Level{"error": LevelError, "warn": LevelWarn, "info": LevelInfo, "debug": LevelDebug, "": LevelWarn} {
		got, err := ParseLevel(name)
		if err != nil || got != want {
			t.Fatalf("ParseLevel(%q) = %s, %v; want %s", name, got, err, want)
		}
	}
}

func TestFailuresAreKeptUntilTheirOwnSuccess(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	Fail(Failure{Op: OpThumbnail, Peer: "user:9", Err: "FILE_REFERENCE_EXPIRED", RequestID: "thumb-1"})
	Fail(Failure{Op: OpUpload, Peer: "user:1", Size: 4096, Mime: "image/png", Err: "FILE_PART_INVALID", RequestID: "up-1"})

	got := Failures()
	if len(got) != 2 {
		t.Fatalf("kept %d failures, want 2: %+v", len(got), got)
	}
	if got[0].Op != OpUpload || got[1].Op != OpThumbnail {
		t.Fatalf("failures are not ordered upload first: %+v", got)
	}
	if got[0].Size != 4096 || got[0].Mime != "image/png" || got[0].RequestID != "up-1" {
		t.Fatalf("upload failure lost its facts: %+v", got[0])
	}
	if got[0].At.IsZero() {
		t.Fatal("failure has no timestamp")
	}

	// A failed upload twice keeps only the newer one, and the thumbnail's
	// failure survives it: they are different operations.
	Fail(Failure{Op: OpUpload, Peer: "user:2", Size: 10, Err: "second", RequestID: "up-2"})
	if got := Failures(); len(got) != 2 || got[0].RequestID != "up-2" {
		t.Fatalf("a second upload failure did not replace the first: %+v", got)
	}

	Clear(OpUpload)
	if got := Failures(); len(got) != 1 || got[0].Op != OpThumbnail {
		t.Fatalf("clearing the upload dropped the wrong entry: %+v", got)
	}
	Clear(OpThumbnail)
	if got := Failures(); len(got) != 0 {
		t.Fatalf("failures survived their success: %+v", got)
	}
}

func TestEntriesAreACopy(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	Errorf("send", "", "one")
	got := Entries()
	got[0].Msg = "edited"
	if Entries()[0].Msg != "one" {
		t.Fatal("Entries handed out the ring itself")
	}
}

func TestFailureTimeIsFilledIn(t *testing.T) {
	Reset()
	t.Cleanup(Reset)
	Fail(Failure{Op: OpUpload})
	if Failures()[0].At.IsZero() {
		t.Fatal("a failure with no time was stored with none")
	}
	before := time.Now()
	Fail(Failure{Op: OpUpload, At: before})
	if !Failures()[0].At.Equal(before) {
		t.Fatal("an explicit time was overwritten")
	}
}
