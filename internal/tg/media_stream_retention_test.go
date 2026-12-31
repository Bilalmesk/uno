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
	s.usePlay("play-1")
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
	for i := 0; i < pausedMediaLimit; i++ {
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
	if len(m.paused) != pausedMediaLimit {
		t.Fatalf("retained %d hints, want %d", len(m.paused), pausedMediaLimit)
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
	for i := 0; i < pausedMediaLimit*3; i++ {
		key := fmt.Sprintf("hint-%03d", i)
		m.rememberPaused(key, pausedMedia{at: now.Add(time.Duration(i) * time.Nanosecond)})
		if len(m.paused) > pausedMediaLimit {
			t.Fatalf("unbounded at insertion %d: %d", i, len(m.paused))
		}
	}
	oldest := fmt.Sprintf("hint-%03d", pausedMediaLimit*2)
	if _, ok := m.paused[oldest]; !ok {
		t.Fatal("oldest surviving hint missing")
	}
	if _, ok := m.paused[fmt.Sprintf("hint-%03d", pausedMediaLimit*2-1)]; ok {
		t.Fatal("older hint survived the cap")
	}
	m.rememberPaused(oldest, pausedMedia{at: now.Add(time.Second), present: 1})
	if len(m.paused) != pausedMediaLimit || m.paused[oldest].present != 1 {
		t.Fatal("refreshing a retained key evicted another hint")
	}
	m.rememberPaused("expired-incoming", pausedMedia{at: now.Add(-2 * streamLifetime)})
	if len(m.paused) != pausedMediaLimit {
		t.Fatal("expired incoming hint changed the count")
	}
	if _, ok := m.paused["expired-incoming"]; ok {
		t.Fatal("expired incoming hint retained")
	}
}
