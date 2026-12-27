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

// An episode the channel posted twice is one episode when it is the same file.
// A re-upload at another size is a different source, and the season leaves that
// one to the person rather than picking a copy for them.
func TestTheSameEpisodePostedTwiceCollapses(t *testing.T) {
	episodes := []Episode{
		{MsgID: 10, Episode: 1, Quality: "1080p", Size: 1000, FileID: 5},
		{MsgID: 20, Episode: 1, Quality: "1080p", Size: 1000, FileID: 5},
		{MsgID: 30, Episode: 2, Quality: "1080p", Size: 1000, FileID: 6},
		{MsgID: 40, Episode: 2, Quality: "1080p", Size: 2000, FileID: 7},
		{MsgID: 50, Episode: 3, EpisodeEnd: 4, Quality: "1080p", Size: 5000, FileID: 8},
		{MsgID: 60, Episode: 3, EpisodeEnd: 4, Quality: "1080p", Size: 5000, FileID: 8},
	}
	collapsed, duplicates := Collapse(episodes)
	if duplicates != 2 {
		t.Fatalf("duplicates = %d, want 2: the same file posted twice, twice", duplicates)
	}
	if len(collapsed) != 4 {
		t.Fatalf("collapsed to %d rows, want 4: episode 2 has two different files", len(collapsed))
	}
	// Among equals the newer message wins, so a repost is the one used.
	if collapsed[0].MsgID != 20 || collapsed[0].Copies != 1 || collapsed[0].Choice {
		t.Fatalf("episode 1 kept %d with %d copies (choice %v), want 20 with 1 and no choice",
			collapsed[0].MsgID, collapsed[0].Copies, collapsed[0].Choice)
	}
	// Episode 2 is two distinct files: both rows stay, both are a choice, and
	// neither is queued by a season.
	if !collapsed[1].Choice || !collapsed[2].Choice {
		t.Fatalf("episode 2 rows are choice %v and %v, want both true", collapsed[1].Choice, collapsed[2].Choice)
	}
	lines, toQueue, bytes := Plan(collapsed, nil, func(id int) string { return "m" })
	if toQueue != 2 || bytes != 1000+5000 {
		t.Fatalf("plan = %d to queue, %d bytes, want 2 and 6000", toQueue, bytes)
	}
	choices := 0
	for _, line := range lines {
		if line.Choice {
			choices++
		}
	}
	if choices != 2 {
		t.Fatalf("the plan reports %d choices, want 2", choices)
	}
	// A range keeps its end through the plan, so a count of episodes waiting on
	// a choice can name the range rather than half of it.
	ranged := false
	for _, line := range lines {
		if line.Episode == 3 && line.EpisodeEnd == 4 {
			ranged = true
		}
	}
	if !ranged {
		t.Fatalf("the range E3-4 lost its end in the plan: %+v", lines)
	}
}

// Two rows for the same episode are still one episode for the list when they are
// the same file, whatever else differs about the messages.
func TestARepostOfTheSameFileIsOneRow(t *testing.T) {
	collapsed, duplicates := Collapse([]Episode{
		{MsgID: 1, Episode: 5, Quality: "720p", Size: 900, FileID: 3},
		{MsgID: 2, Episode: 5, Quality: "720p", Size: 900, FileID: 3},
	})
	if duplicates != 1 || len(collapsed) != 1 || collapsed[0].Choice {
		t.Fatalf("collapsed to %d rows with %d duplicates (choice %v), want one row, one duplicate, no choice",
			len(collapsed), duplicates, collapsed[0].Choice)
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

// A repost of a file that is already here must not be queued again: the saved
// copy is the one kept, however much newer the second post is.
func TestTheCopyAlreadySavedIsTheOneKept(t *testing.T) {
	collapsed, duplicates := Collapse([]Episode{
		{MsgID: 12, Episode: 1, Quality: "1080p", Size: 1000, FileID: 100, Saved: true},
		{MsgID: 13, Episode: 1, Quality: "1080p", Size: 1000, FileID: 100},
	})
	if duplicates != 1 || len(collapsed) != 1 {
		t.Fatalf("collapsed to %d rows with %d duplicates, want one and one", len(collapsed), duplicates)
	}
	if collapsed[0].MsgID != 12 {
		t.Fatalf("kept message %d, want 12: that is the copy already on disk", collapsed[0].MsgID)
	}
	saved := map[string]bool{media(12): true}
	lines, toQueue, bytes := Plan(collapsed, func(id string) bool { return saved[id] }, media)
	if toQueue != 0 || bytes != 0 {
		t.Fatalf("plan = %d to queue / %d bytes, want 0 / 0: the file is already here", toQueue, bytes)
	}
	if !lines[0].Saved {
		t.Fatal("the kept row must say it is saved")
	}
}

// A checkpoint is evidence, and it belongs to one message. Two posts of the
// same file where only the older one holds the checkpoint must keep the older
// one, or the bytes already on disk are thrown away and charged again.
func TestTheCopyWithReusableBytesIsTheOneKept(t *testing.T) {
	collapsed, _ := Collapse([]Episode{
		{MsgID: 12, Episode: 1, Quality: "1080p", Size: 1048576, FileID: 100, Done: 524288},
		{MsgID: 13, Episode: 1, Quality: "1080p", Size: 1048576, FileID: 100},
	})
	if collapsed[0].MsgID != 12 {
		t.Fatalf("kept message %d, want 12: that is the copy with the checkpoint", collapsed[0].MsgID)
	}
	lines, toQueue, bytes := Plan(collapsed, nil, media)
	if toQueue != 1 || bytes != 524288 {
		t.Fatalf("plan = %d to queue / %d bytes, want 1 / 524288", toQueue, bytes)
	}
	if !lines[0].Partial || lines[0].Done != 524288 {
		t.Fatalf("partial = %v done = %d, want a part-done row of 524288", lines[0].Partial, lines[0].Done)
	}
}

// Two rows with no document id are not known to be the same file, so they are
// not collapsed on a shared title, and neither is offered as a choice: nothing
// there can be fetched.
func TestAFileWithNoIdentityDoesNotCollapse(t *testing.T) {
	collapsed, duplicates := Collapse([]Episode{
		{MsgID: 1, Episode: 1, Quality: "1080p", Title: "The Gift"},
		{MsgID: 2, Episode: 1, Quality: "1080p", Title: "The Gift"},
	})
	if duplicates != 0 || len(collapsed) != 2 {
		t.Fatalf("collapsed to %d rows with %d duplicates, want two and none", len(collapsed), duplicates)
	}
	lines, toQueue, _ := Plan(collapsed, nil, media)
	if toQueue != 0 {
		t.Fatalf("to queue = %d, want 0: nothing with no identity can be fetched", toQueue)
	}
	for i, line := range lines {
		if !line.Unavailable || line.Choice {
			t.Fatalf("row %d: unavailable = %v, choice = %v, want unavailable and not a choice", i, line.Unavailable, line.Choice)
		}
	}
}

// A row queued over a conflicting earlier attempt is counted as queued but not
// priced: the reuse is unknown until the worker revalidates it.
func TestAQueuedConflictIsNotPriced(t *testing.T) {
	got := Summarise([]Line{
		{MsgID: 1, Size: 1000, Queued: 7},
		{MsgID: 2, Size: 2000, Queued: 8, Conflict: true},
	})
	if got.Queued != 2 {
		t.Fatalf("queued = %d, want 2", got.Queued)
	}
	if got.Bytes != 1000 {
		t.Fatalf("bytes = %d, want only the row whose cost is known (1000)", got.Bytes)
	}
}
