package bulkplan

import (
	"strconv"
	"testing"
)

func media(msgID int) string { return "channel:9|" + strconv.Itoa(msgID) }

// The number a person reads before pressing the button must be the number of
// episodes the button will really queue. An episode with no document id or no
// size cannot be queued, so it is named unavailable rather than counted.
func TestPlanCountsOnlyWhatCanBeQueued(t *testing.T) {
	episodes := []Episode{
		{MsgID: 1, Episode: 1, Quality: "1080p", Size: 100, FileID: 10},
		{MsgID: 2, Episode: 2, Quality: "1080p", Size: 200, FileID: 20},
		{MsgID: 3, Episode: 3, Quality: "1080p", Size: 300},           // no document id
		{MsgID: 4, Episode: 4, Quality: "1080p", Size: 0, FileID: 40}, // no size
	}
	saved := map[string]bool{media(2): true}
	lines, toQueue, bytes := Plan(episodes, func(id string) bool { return saved[id] }, media)

	if len(lines) != 4 {
		t.Fatalf("lines = %d, want 4", len(lines))
	}
	if toQueue != 1 || bytes != 100 {
		t.Fatalf("plan = %d episodes / %d bytes, want 1 / 100 - only episode 1 can be queued", toQueue, bytes)
	}
	if !lines[1].Saved {
		t.Fatal("episode 2 is already saved and must say so")
	}
	if !lines[2].Unavailable || !lines[3].Unavailable {
		t.Fatal("an episode with no document id or no size is unavailable, not queued")
	}
	if lines[0].Unavailable {
		t.Fatal("a queueable episode was marked unavailable")
	}
}

// A POST that queues nine of twelve must say nine and name the three, never
// twelve.
func TestSummariseCountsWhatHappenedAndNamesTheFailures(t *testing.T) {
	lines := []Line{
		{MsgID: 1, Size: 100, Queued: 7},
		{MsgID: 2, Size: 200, Queued: 8},
		{MsgID: 3, Size: 300, Failed: true},
		{MsgID: 4, Size: 400, Unavailable: true},
	}
	got := Summarise(lines)
	if got.Queued != 2 || got.Bytes != 300 {
		t.Fatalf("summary = %d / %d, want 2 / 300", got.Queued, got.Bytes)
	}
	if len(got.Failed) != 1 || got.Failed[0] != 3 {
		t.Fatalf("failed = %v, want [3]", got.Failed)
	}
	if got.Unavailable != 1 {
		t.Fatalf("unavailable = %d, want 1", got.Unavailable)
	}
}
