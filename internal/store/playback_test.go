package store

import (
	"path/filepath"
	"testing"
)

func openPlaybackStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

// The place a video was left has to survive the store being closed and opened
// again: that is the whole point of keeping it, and an in-memory map would pass
// every check that does not restart anything.
func TestAPlaceSurvivesAReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "uno.db")
	s, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if err := s.SetPlaybackPosition("user:1", 412, 754.5, 1800); err != nil {
		t.Fatalf("set: %v", err)
	}
	s.Close()

	again, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer again.Close()
	got, ok, err := again.PlaybackPosition("user:1", 412)
	if err != nil || !ok {
		t.Fatalf("read back: ok=%v err=%v", ok, err)
	}
	if got.Position != 754.5 || got.Duration != 1800 {
		t.Fatalf("position = %v of %v, want 754.5 of 1800", got.Position, got.Duration)
	}
	if !got.WorthResuming() {
		t.Fatal("a place 754 seconds into an episode is worth resuming")
	}
}

// The same message id in another conversation is another video: the place is
// keyed by both, so two channels cannot take each other's position.
func TestAPlaceBelongsToOneConversation(t *testing.T) {
	s := openPlaybackStore(t)
	if err := s.SetPlaybackPosition("user:1", 412, 600, 1800); err != nil {
		t.Fatalf("set: %v", err)
	}
	if _, ok, _ := s.PlaybackPosition("user:2", 412); ok {
		t.Fatal("another conversation read the first one's place")
	}
	if _, ok, _ := s.PlaybackPosition("user:1", 413); ok {
		t.Fatal("another message read the first one's place")
	}
}

// Beginning a video again, or watching it to the end, is not a place to come
// back to: both forget the row rather than storing it.
func TestTheStartAndTheEndAreNotPlaces(t *testing.T) {
	s := openPlaybackStore(t)
	if err := s.SetPlaybackPosition("user:1", 412, 600, 1800); err != nil {
		t.Fatalf("set: %v", err)
	}
	if err := s.SetPlaybackPosition("user:1", 412, 0, 1800); err != nil {
		t.Fatalf("rewind: %v", err)
	}
	if _, ok, _ := s.PlaybackPosition("user:1", 412); ok {
		t.Fatal("starting over kept a place")
	}
	if err := s.SetPlaybackPosition("user:1", 412, 1795, 1800); err != nil {
		t.Fatalf("finish: %v", err)
	}
	if _, ok, _ := s.PlaybackPosition("user:1", 412); ok {
		t.Fatal("a finished video kept a place")
	}
}

// A position is stored once per message however often it is written, so the
// throttled saves during playback leave one row rather than a trail of them.
func TestSavingAgainReplacesThePlace(t *testing.T) {
	s := openPlaybackStore(t)
	for _, at := range []float64{120, 240, 360} {
		if err := s.SetPlaybackPosition("user:1", 412, at, 1800); err != nil {
			t.Fatalf("set %v: %v", at, err)
		}
	}
	var rows int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM playback_positions`).Scan(&rows); err != nil {
		t.Fatalf("count: %v", err)
	}
	if rows != 1 {
		t.Fatalf("rows = %d, want 1", rows)
	}
	got, _, _ := s.PlaybackPosition("user:1", 412)
	if got.Position != 360 {
		t.Fatalf("position = %v, want the last one written (360)", got.Position)
	}
	if err := s.ClearPlaybackPosition("user:1", 412); err != nil {
		t.Fatalf("clear: %v", err)
	}
	if _, ok, _ := s.PlaybackPosition("user:1", 412); ok {
		t.Fatal("clearing kept a place")
	}
}
