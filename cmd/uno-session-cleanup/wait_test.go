package main

import (
	"errors"
	"testing"
	"time"
)

func TestWaitClearReturnsAsSoonAsNothingIsLeft(t *testing.T) {
	polls := 0
	err := waitClear(func() ([]string, error) {
		polls++
		return nil, nil
	}, time.Second, time.Millisecond)
	if err != nil {
		t.Fatalf("a clear first look is not a failure: %v", err)
	}
	if polls != 1 {
		t.Fatalf("it should stop at the first clear look, took %d", polls)
	}
}

func TestWaitClearWaitsThroughThePollsItNeeds(t *testing.T) {
	polls := 0
	err := waitClear(func() ([]string, error) {
		polls++
		if polls < 3 {
			return []string{"uno-shell.exe"}, nil
		}
		return nil, nil
	}, time.Second, time.Millisecond)
	if err != nil {
		t.Fatalf("it left within the bound: %v", err)
	}
	if polls != 3 {
		t.Fatalf("it should have looked three times, took %d", polls)
	}
}

func TestWaitClearGivesUpAtTheBoundAndNamesWhatHeldIt(t *testing.T) {
	started := time.Now()
	err := waitClear(func() ([]string, error) {
		return []string{"uno-shell.exe (held open)"}, nil
	}, 20*time.Millisecond, time.Millisecond)
	if !errors.Is(err, errStillThere) {
		t.Fatalf("an app that never leaves is that error, got %v", err)
	}
	if want := "uno-shell.exe (held open)"; !contains(err.Error(), want) {
		t.Fatalf("the failure has to name what held it, got %q", err.Error())
	}
	if elapsed := time.Since(started); elapsed > time.Second {
		t.Fatalf("the bound has to end the wait, took %s", elapsed)
	}
}

func TestWaitClearPassesOnARealError(t *testing.T) {
	boom := errors.New("no snapshot")
	if err := waitClear(func() ([]string, error) { return nil, boom }, time.Second, time.Millisecond); !errors.Is(err, boom) {
		t.Fatalf("an error is not something to wait out, got %v", err)
	}
}

func contains(haystack, needle string) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}

// A process is ours by its image path, not by its name and never by its pid: a
// pid is a number the system can hand to another program, and a same-named
// binary in another folder is somebody else's.
func TestOnlyTheAppsOwnImageCounts(t *testing.T) {
	const dir = `C:\Users\bilal\AppData\Local\Uno`
	cases := []struct {
		name    string
		running string
		want    bool
	}{
		{"the app itself", dir + `\uno-shell.exe`, true},
		{"the same path as Windows reports it", `c:\users\BILAL\appdata\local\uno\UNO-SHELL.EXE`, true},
		{"a same-named binary somewhere else", `C:\Users\bilal\Downloads\uno-shell.exe`, false},
		{"another program in the app's own folder", dir + `\uno-session-cleanup.exe`, false},
		{"a path that only ends the same", `D:\builds\Uno\uno-shell.exe`, false},
	}
	for _, c := range cases {
		if got := sameImage(c.running, dir+`\uno-shell.exe`); got != c.want {
			t.Fatalf("%s: sameImage(%q) = %v, want %v", c.name, c.running, got, c.want)
		}
	}
}
