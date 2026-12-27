// Package bulkplan turns an indexed season into the answer a person reads before
// pressing a button, and then into the count of what actually happened.
//
// It is separate from the HTTP handler on purpose: the arithmetic that decides
// whether the total says twelve or nine is the part that must not be wrong, and
// keeping it here means it can be tested without a Telegram client.
package bulkplan

// Episode is one indexed variant of one episode.
type Episode struct {
	MsgID   int    `json:"msg_id"`
	Episode int    `json:"episode"`
	Quality string `json:"quality"`
	Title   string `json:"title"`
	Size    int64  `json:"size"`
	FileID  int64  `json:"file_id"`
	// Done is how much of this file is already on disk from an earlier attempt.
	// It is what makes a season that is half downloaded price itself honestly:
	// the total is what is still to fetch, not what the files add up to.
	Done int64 `json:"done"`
	// EpisodeEnd is the last episode of a range, and it is part of what makes
	// two rows the same episode.
	EpisodeEnd int `json:"episode_end"`
	// Copies is how many messages held this episode before they were collapsed
	// into this one.
	Copies int `json:"copies,omitempty"`
	// Saved says this file is already here. It is what lets a season tell a
	// repost it already has from one it still needs.
	Saved bool `json:"saved,omitempty"`
	// Choice says this episode has more than one distinct file - a re-upload at
	// another size, a second source - so the queue must not pick one for the
	// person. It is theirs to choose in the list.
	Choice bool `json:"choice,omitempty"`
	// Conflict says an earlier attempt left something for this episode that
	// cannot be trusted for this file. It is reported as its own state rather
	// than priced: a number built on bytes the download may not be able to reuse
	// is a number that will be wrong in the direction people notice.
	Conflict bool `json:"conflict,omitempty"`
}

// Collapse folds the same episode back to one row. A channel that posts an
// episode twice - a repost, a second upload at the same quality - indexes two
// messages for one episode, and a season queued from that list would fetch the
// same episode twice and count it twice. The copies are counted so the person
// can be told, and the one kept is the copy with the most evidence behind it:
// one already on disk, then one whose checkpoint can be reused, then one that
// can be fetched at all, and only then the newer message.
func Collapse(episodes []Episode) (out []Episode, duplicates int) {
	// Two messages are the same episode only when they are the same file. A
	// re-upload at another size is a different source, and the queue choosing
	// between them would be the app deciding which copy the person wants.
	type key struct {
		episode, end int
		fileID, size int64
	}
	index := map[key]int{}
	for _, e := range episodes {
		if e.FileID <= 0 || e.Size <= 0 {
			// Nothing here says what this file is, so nothing says two of
			// these are the same file. They stay as their own rows and are
			// reported unavailable rather than collapsed on a shared title.
			out = append(out, e)
			continue
		}
		k := key{e.Episode, e.EpisodeEnd, e.FileID, e.Size}
		at, seen := index[k]
		if !seen {
			index[k] = len(out)
			out = append(out, e)
			continue
		}
		duplicates++
		kept := out[at]
		if better(e, kept) {
			// The copies are still one episode, so the count travels with the
			// row that was kept rather than being lost with the one dropped.
			e.Copies = kept.Copies + 1
			out[at] = e
		} else {
			out[at] = kept
		}
	}
	// What is left at the same episode but as different files is a choice, not
	// a duplicate: the person picks, and the season leaves it alone.
	// Only files whose identity is known can be a choice: a row with no
	// document id is unavailable, and offering it as one of two things to pick
	// from would be offering something that cannot be fetched.
	seen := map[[2]int]int{}
	for i := range out {
		if out[i].FileID > 0 && out[i].Size > 0 {
			k := [2]int{out[i].Episode, out[i].EpisodeEnd}
			seen[k]++
		}
	}
	for i := range out {
		if out[i].FileID <= 0 || out[i].Size <= 0 {
			continue
		}
		if seen[[2]int{out[i].Episode, out[i].EpisodeEnd}] > 1 {
			out[i].Choice = true
		}
	}
	return out, duplicates
}

// better says which of two copies of the same episode the queue should use.
// They are the same file, so what separates them is evidence: one may already
// be on disk, one may hold a checkpoint whose bytes can be reused, one may be
// the only one that can be fetched at all. Only after all of that does it come
// down to which message is newer - keeping the newest by default charged again
// for a file the person already had, and threw away bytes already on disk.
func better(a, b Episode) bool {
	if a.Saved != b.Saved {
		return a.Saved
	}
	if a.Conflict != b.Conflict {
		return !a.Conflict
	}
	aReuse, bReuse := a.Done > 0, b.Done > 0
	if aReuse != bReuse {
		return aReuse
	}
	aFetchable := a.FileID > 0 && a.Size > 0
	bFetchable := b.FileID > 0 && b.Size > 0
	if aFetchable != bFetchable {
		return aFetchable
	}
	return a.MsgID > b.MsgID
}

// Line is one row of the answer.
type Line struct {
	MsgID   int `json:"msg_id"`
	Episode int `json:"episode"`
	// EpisodeEnd is the last episode of a range. It is part of what identifies
	// the episode, so a season that is waiting on a choice counts a range once
	// rather than once per file behind it.
	EpisodeEnd  int    `json:"episode_end,omitempty"`
	Quality     string `json:"quality"`
	Size        int64  `json:"size"`
	Title       string `json:"title"`
	Saved       bool   `json:"saved"`
	Unavailable bool   `json:"unavailable,omitempty"`
	Queued      int64  `json:"queued_id,omitempty"`
	Failed      bool   `json:"failed,omitempty"`
	// Partial says this file is already here in part, and Done is how much of
	// it. The person is told before they commit, and the total is the rest.
	Partial bool  `json:"partial,omitempty"`
	Done    int64 `json:"done,omitempty"`
	// Choice says this episode has more than one distinct file behind it, so the
	// season cannot queue it without the person picking one.
	Choice bool `json:"choice,omitempty"`
	// Conflict says an earlier attempt left something for this episode that
	// cannot be trusted for this file, so its cost is unknown rather than
	// guessed.
	Conflict bool `json:"conflict,omitempty"`
}

// Plan marks what is already saved and what cannot be queued at all, and counts
// only what the queue will really take. An episode with no document id or no
// size cannot be queued, so counting it would make the number the person reads
// bigger than the thing the button does.
func Plan(episodes []Episode, saved func(mediaID string) bool, mediaID func(msgID int) string) (lines []Line, toQueue int, bytes int64) {
	lines = make([]Line, 0, len(episodes))
	for _, e := range episodes {
		line := Line{MsgID: e.MsgID, Episode: e.Episode, EpisodeEnd: e.EpisodeEnd, Quality: e.Quality, Size: e.Size, Title: e.Title}
		if saved != nil {
			line.Saved = saved(mediaID(e.MsgID))
		}
		if !line.Saved {
			if e.Choice {
				// Not priced and not queued: which file the person wants is
				// their decision, and a season that picked one would be the app
				// deciding it for them.
				line.Choice = true
			} else if e.FileID <= 0 || e.Size <= 0 {
				line.Unavailable = true
			} else {
				toQueue++
				// A part-done file is queued again, but what it will cost is
				// the part that is not here yet. Counting the whole size would
				// charge the person twice for the same bytes and make the
				// season look bigger the more of it they already have.
				done := e.Done
				if done < 0 {
					done = 0
				}
				if done > e.Size {
					done = e.Size
				}
				line.Partial = done > 0
				line.Done = done
				line.Conflict = e.Conflict
				// A conflict is not priced: what the download will reuse is not
				// known until the worker revalidates it.
				if !e.Conflict {
					bytes += e.Size - done
				}
			}
		}
		lines = append(lines, line)
	}
	return lines, toQueue, bytes
}

// Summary is what the queue did, counted after the fact rather than from the
// plan: a season that queued nine of twelve says nine and names the three.
type Summary struct {
	Queued      int   `json:"queued"`
	Bytes       int64 `json:"bytes"`
	Failed      []int `json:"failed"`
	Unavailable int   `json:"unavailable"`
}

func Summarise(lines []Line) Summary {
	out := Summary{Failed: []int{}}
	for _, line := range lines {
		switch {
		case line.Queued != 0:
			out.Queued++
			// A row queued over a conflicting earlier attempt is not priced:
			// what the worker can reuse is not known until it revalidates.
			if !line.Conflict {
				out.Bytes += line.Size
			}
		case line.Failed:
			out.Failed = append(out.Failed, line.MsgID)
		case line.Unavailable:
			out.Unavailable++
		}
	}
	return out
}
