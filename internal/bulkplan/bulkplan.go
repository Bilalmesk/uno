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
}

// Line is one row of the answer.
type Line struct {
	MsgID       int    `json:"msg_id"`
	Episode     int    `json:"episode"`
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
}

// Plan marks what is already saved and what cannot be queued at all, and counts
// only what the queue will really take. An episode with no document id or no
// size cannot be queued, so counting it would make the number the person reads
// bigger than the thing the button does.
func Plan(episodes []Episode, saved func(mediaID string) bool, mediaID func(msgID int) string) (lines []Line, toQueue int, bytes int64) {
	lines = make([]Line, 0, len(episodes))
	for _, e := range episodes {
		line := Line{MsgID: e.MsgID, Episode: e.Episode, Quality: e.Quality, Size: e.Size, Title: e.Title}
		if saved != nil {
			line.Saved = saved(mediaID(e.MsgID))
		}
		if !line.Saved {
			if e.FileID <= 0 || e.Size <= 0 {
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
				bytes += e.Size - done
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
			out.Bytes += line.Size
		case line.Failed:
			out.Failed = append(out.Failed, line.MsgID)
		case line.Unavailable:
			out.Unavailable++
		}
	}
	return out
}
