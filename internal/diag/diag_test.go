package diag

import "testing"

func TestLevelDefaultsToErrorsAndWarningsAndCanBeRaised(t *testing.T) {
	SetLevel(LevelWarn)
	t.Cleanup(func() { SetLevel(LevelWarn) })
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
