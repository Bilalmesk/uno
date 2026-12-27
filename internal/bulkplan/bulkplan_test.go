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

// A season that is half here prices what is left, not the files added up: the
// bytes already on disk were paid for by the first attempt.
func TestAPartDoneEpisodeCostsWhatIsLeft(t *testing.T) {
	episodes := []Episode{
		{MsgID: 1, Episode: 1, Quality: "1080p", Size: 2000, FileID: 9, Done: 1500},
		{MsgID: 2, Episode: 2, Quality: "1080p", Size: 3000, FileID: 9},
		{MsgID: 3, Episode: 3, Quality: "1080p", Size: 1000, FileID: 9, Done: 1000},
		{MsgID: 4, Episode: 4, Quality: "1080p", Size: 800, FileID: 9, Done: 4000},
	}
	lines, toQueue, bytes := Plan(episodes, nil, func(id int) string { return "m" + string(rune('0'+id)) })
	if toQueue != 4 {
		t.Fatalf("to queue = %d, want 4", toQueue)
	}
	if !lines[0].Partial || lines[0].Done != 1500 {
		t.Fatalf("a half-done episode = partial %v done %d, want true and 1500", lines[0].Partial, lines[0].Done)
	}
	if lines[1].Partial || lines[1].Done != 0 {
		t.Fatalf("an untouched episode = partial %v done %d, want false and 0", lines[1].Partial, lines[1].Done)
	}
	// A file that says it is finished costs nothing more, and a Done past the
	// size is a bad number rather than a negative charge: 500 left of the first,
	// 3000 for the untouched one, nothing for the other two.
	if bytes != 500+3000 {
		t.Fatalf("bytes = %d, want the remaining %d", bytes, 500+3000)
	}
}

// An episode the channel posted twice is one episode. A season queued from a
// list that still held both would fetch it twice and charge for it twice.
func TestTheSameEpisodePostedTwiceCollapses(t *testing.T) {
	episodes := []Episode{
		{MsgID: 10, Episode: 1, Quality: "1080p", Size: 1000, FileID: 5},
		{MsgID: 20, Episode: 1, Quality: "1080p", Size: 1000, FileID: 5},
		{MsgID: 30, Episode: 2, Quality: "1080p", Size: 0, FileID: 0},
		{MsgID: 40, Episode: 2, Quality: "1080p", Size: 2000, FileID: 6},
		{MsgID: 50, Episode: 3, EpisodeEnd: 4, Quality: "1080p", Size: 5000, FileID: 7},
		{MsgID: 60, Episode: 3, EpisodeEnd: 4, Quality: "1080p", Size: 5000, FileID: 7},
	}
	collapsed, duplicates := Collapse(episodes)
	if duplicates != 3 {
		t.Fatalf("duplicates = %d, want 3: one per episode posted twice", duplicates)
	}
	if len(collapsed) != 3 {
		t.Fatalf("collapsed to %d rows, want 3", len(collapsed))
	}
	// Among equals the newer message wins, so a repost is the one used.
	if collapsed[0].MsgID != 20 || collapsed[0].Copies != 1 {
		t.Fatalf("episode 1 kept %d with %d copies, want 20 with 1", collapsed[0].MsgID, collapsed[0].Copies)
	}
	// A copy that cannot be fetched loses to one that can, whatever its age.
	if collapsed[1].MsgID != 40 {
		t.Fatalf("episode 2 kept %d, want the fetchable 40", collapsed[1].MsgID)
	}
	// A range is its own episode: 3-4 is not episode 3.
	if collapsed[2].EpisodeEnd != 4 || collapsed[2].Copies != 1 {
		t.Fatalf("the 3-4 range collapsed wrongly: %+v", collapsed[2])
	}
	_, toQueue, bytes := Plan(collapsed, nil, func(id int) string { return "m" })
	if toQueue != 3 || bytes != 1000+2000+5000 {
		t.Fatalf("plan = %d to queue, %d bytes, want 3 and 8000", toQueue, bytes)
	}
}

// A row that exists but cannot be trusted for this file is a state, not a cost:
// pricing it would put a number in front of the person that the download may
// not be able to keep.
func TestAConflictIsReportedRatherThanPriced(t *testing.T) {
	episodes := []Episode{
		{MsgID: 1, Episode: 1, Quality: "1080p", Size: 1000, FileID: 9, Conflict: true},
		{MsgID: 2, Episode: 2, Quality: "1080p", Size: 2000, FileID: 9},
	}
	lines, toQueue, bytes := Plan(episodes, nil, func(id int) string { return "m" })
	if !lines[0].Conflict {
		t.Fatal("the conflicted episode was not reported as one")
	}
	if toQueue != 2 {
		t.Fatalf("to queue = %d, want 2: a conflict is still something to fetch", toQueue)
	}
	if bytes != 2000 {
		t.Fatalf("bytes = %d, want only the episode whose cost is known (2000)", bytes)
	}
}
