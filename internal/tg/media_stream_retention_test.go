package tg

import (
	"bytes"
	"fmt"
	"os"
	"testing"
	"time"
)

// The production pause path prunes old hints and bounds memory without
// changing media files, the active fetch, or the trust checks on reopen.
func TestPausedMediaRetentionThroughPause(t *testing.T) {
	m := &Manager{}
	s := newTestStream(t, 2*streamPart)
	s.peer, s.id, s.cacheID = "user:1", 1000, "user:1:1000:full"
	if !s.takePlay("play-1") {
		t.Fatal("could not join test stream")
	}
	s.retire = func(x *MediaStream) { m.retireStream(s.cacheID, x) }
	m.streams = map[string]*MediaStream{s.cacheID: s}

	body := bytes.Repeat([]byte{0x41}, int(streamPart))
	if n, err := (&streamWriter{s: s}).WriteAt(body, 0); err != nil || n != len(body) {
		t.Fatalf("seed real part: %d, %v", n, err)
	}
	before, err := os.ReadFile(s.path)
	if err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(s.path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	m.paused = make(map[string]pausedMedia)
	for i := 0; i < maxPausedMedia; i++ {
		key := fmt.Sprintf("user:1:%03d:full", i+1)
		m.paused[key] = pausedMedia{
			have: []bool{true, false}, present: streamPart, size: s.size,
			mod: st.ModTime(), at: now.Add(-time.Minute),
		}
	}
	m.paused["expired"] = pausedMedia{at: now.Add(-2 * streamLifetime)}

	if present, stopped := m.PauseStream(s.peer, s.id, "play-1"); !stopped || present != streamPart {
		t.Fatalf("pause = %d, %v", present, stopped)
	}
	if len(m.paused) != maxPausedMedia {
		t.Fatalf("retained %d hints, want %d", len(m.paused), maxPausedMedia)
	}
	if _, ok := m.paused["expired"]; ok {
		t.Fatal("expired hint retained")
	}
	if _, ok := m.paused["user:1:001:full"]; ok {
		t.Fatal("oldest tied key was not evicted deterministically")
	}
	if _, ok := m.paused["user:1:002:full"]; !ok {
		t.Fatal("unnecessary eviction")
	}
	for _, key := range []string{"expired", "user:1:001:full"} {
		have := make([]bool, 2)
		if present := m.resumeParts(key, s.size, s.path, have); present != 0 || have[0] || have[1] {
			t.Fatalf("evicted hint %q credited %d bytes, %v", key, present, have)
		}
	}
	have := make([]bool, 2)
	if present := m.resumeParts(s.cacheID, s.size, s.path, have); present != streamPart || !have[0] || have[1] {
		t.Fatalf("fresh hint lost: %d, %v", present, have)
	}
	if present := m.resumeParts(s.cacheID, s.size, s.path, make([]bool, 2)); present != 0 {
		t.Fatalf("fresh hint used twice: %d", present)
	}
	after, err := os.ReadFile(s.path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("retention changed media file: %v", err)
	}
}

func TestPausedMediaRetentionRepeatedInsert(t *testing.T) {
	m := &Manager{}
	now := time.Now()
	for i := 0; i < maxPausedMedia*3; i++ {
		key := fmt.Sprintf("hint-%03d", i)
		m.rememberPaused(key, pausedMedia{at: now.Add(time.Duration(i) * time.Nanosecond)})
		if len(m.paused) > maxPausedMedia {
			t.Fatalf("unbounded at insertion %d: %d", i, len(m.paused))
		}
	}
	oldest := fmt.Sprintf("hint-%03d", maxPausedMedia*2)
	if _, ok := m.paused[oldest]; !ok {
		t.Fatal("oldest surviving hint missing")
	}
	if _, ok := m.paused[fmt.Sprintf("hint-%03d", maxPausedMedia*2-1)]; ok {
		t.Fatal("older hint survived the cap")
	}
	m.rememberPaused(oldest, pausedMedia{at: now.Add(time.Second), present: 1})
	if len(m.paused) != maxPausedMedia || m.paused[oldest].present != 1 {
		t.Fatal("refreshing a retained key evicted another hint")
	}
	m.rememberPaused("expired-incoming", pausedMedia{at: now.Add(-2 * streamLifetime)})
	if len(m.paused) != maxPausedMedia {
		t.Fatal("expired incoming hint changed the count")
	}
	if _, ok := m.paused["expired-incoming"]; ok {
		t.Fatal("expired incoming hint retained")
	}
}

// Remaining proof, stated rather than implied: this test calls rememberPaused
// directly, so it does not exercise the held pause -> replacement -> publication
// interleaving in production. Two branches of the guard are not reachable
// through PauseStream without a seam: a hint arriving while a successor stream is
// live for the same cache id, and a successive pause publishing an older hint
// than the one already held. OpenStream can also consume a hint before keepStream
// registers the successor, so this guard alone does not prove atomic pause/reopen
// ownership. A deterministic held PauseStream case is the follow-up; nothing here
// should be read as covering it.
func TestDelayedPausedMediaPublication(t *testing.T) {
	now := time.Now()
	m := &Manager{}
	m.rememberPaused("same", pausedMedia{at: now, present: 7})
	m.rememberPaused("same", pausedMedia{at: now.Add(-time.Second), present: 1})
	if got := m.paused["same"].present; got != 7 {
		t.Errorf("older publication replaced newer progress: %d", got)
	}
	m.streams = map[string]*MediaStream{"live": {}}
	m.rememberPaused("live", pausedMedia{at: now})
	if _, ok := m.paused["live"]; ok {
		t.Error("published a hint over a replacement stream")
	}
	m = &Manager{}
	for i := 0; i < maxPausedMedia; i++ {
		m.rememberPaused(fmt.Sprintf("hint-%03d", i), pausedMedia{at: now})
	}
	for _, test := range []struct {
		key string
		at  time.Time
	}{
		{"older", now.Add(-time.Second)}, {"aaa", now},
	} {
		m.rememberPaused(test.key, pausedMedia{at: test.at})
		if _, ok := m.paused[test.key]; ok || len(m.paused) != maxPausedMedia {
			t.Errorf("late hint %q evicted a more recent or higher ranked hint", test.key)
		}
	}
}

func BenchmarkRememberPausedFull(b *testing.B) {
	m := &Manager{}
	now := time.Now()
	for i := 0; i < maxPausedMedia; i++ {
		m.rememberPaused(fmt.Sprint(i), pausedMedia{at: now.Add(time.Duration(i))})
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		m.rememberPaused("0", pausedMedia{at: now.Add(time.Duration(i))})
	}
}
