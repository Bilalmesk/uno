package store

import (
	"encoding/json"
	"strings"
)

// A message never goes backwards once it has media.
//
// Telegram sends the same message more than once and not every copy carries
// every field. For text the rule is already "an empty incoming field keeps what
// the row knows". Media is different, because the copy that carries less is not
// empty: a stripped photo arrives as `{"kind":"photo","missing":true}`, which is
// a full value saying the file is gone, and it used to overwrite a complete copy
// in the same row. The page then drew the message as a card instead of the
// picture that had already been on screen - a message going backwards.
//
// So each copy is ranked, and a lower rank never replaces a higher one:
//
//	2  a copy that carries its media
//	1  a copy that says its media is gone (missing, or a stripped file)
//	0  no media at all: nothing to say, and the row keeps what it has
//
// The rank is decided from the classified shape, not from one field of one kind,
// so it holds for every kind at once and does not need a new case when Telegram
// strips something else. A tie lets the incoming copy win: a caption, a
// duration or a size on the same file is newer information.
func mediaRank(raw string) int {
	if strings.TrimSpace(raw) == "" {
		return 0
	}
	var info struct {
		Kind    string `json:"kind"`
		Missing bool   `json:"missing"`
	}
	if err := json.Unmarshal([]byte(raw), &info); err != nil {
		return 0
	}
	if info.Kind == "" {
		return 0
	}
	if info.Missing {
		return 1
	}
	return 2
}

// mediaMayReplace reports whether an incoming copy may replace the one a row
// already holds.
func mediaMayReplace(stored, incoming string) bool {
	return mediaRank(incoming) >= mediaRank(stored)
}
