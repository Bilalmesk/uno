package store

import (
	"database/sql"
	"errors"
	"time"
)

// A video is watched in pieces, and the place a person stopped at is the one
// fact the client has to keep for them: closing the player, closing the app or
// coming back the next evening must not cost them their place in an episode.
// It is stored per conversation and message, because that is what identifies
// the file - the same episode queued from a channel and forwarded elsewhere is
// two messages and two places, and guessing between them would be worse than
// starting over.

// A place nearer than this to the start is not a place: it is the beginning,
// and offering to resume there would be noise.
const playbackResumeFloor = 3.0

// A place this close to the end is finished, not paused: coming back to the
// last ten seconds of an episode is never what the person wanted.
const playbackFinishedTail = 10.0

// PlaybackPosition is where a video was left, and how long it is.
type PlaybackPosition struct {
	Position float64 `json:"position"`
	Duration float64 `json:"duration"`
}

// WorthResuming says this position is somewhere in the middle of a video
// rather than at its start or its end.
func (p PlaybackPosition) WorthResuming() bool {
	if p.Position < playbackResumeFloor {
		return false
	}
	if p.Duration > 0 && p.Position >= p.Duration-playbackFinishedTail {
		return false
	}
	return true
}

// SetPlaybackPosition remembers where a video was left. A position at the
// start, or one that has reached the end, forgets the place instead of storing
// it: the next open should begin at the beginning.
func (s *Store) SetPlaybackPosition(peerKey string, msgID int, position, duration float64) error {
	if peerKey == "" || msgID <= 0 {
		return errors.New("playback position needs a conversation and a message")
	}
	if position < 0 {
		position = 0
	}
	if !(PlaybackPosition{Position: position, Duration: duration}).WorthResuming() {
		return s.ClearPlaybackPosition(peerKey, msgID)
	}
	_, err := s.db.Exec(`INSERT INTO playback_positions (peer_key, msg_id, position, duration, updated_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(peer_key, msg_id) DO UPDATE SET position = excluded.position, duration = excluded.duration, updated_at = excluded.updated_at`,
		peerKey, msgID, position, duration, time.Now().Unix())
	return err
}

// PlaybackPosition reads where a video was left. A missing row is not an
// error: it means the video has no place to come back to.
func (s *Store) PlaybackPosition(peerKey string, msgID int) (PlaybackPosition, bool, error) {
	var p PlaybackPosition
	err := s.db.QueryRow(`SELECT position, duration FROM playback_positions WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID).
		Scan(&p.Position, &p.Duration)
	if errors.Is(err, sql.ErrNoRows) {
		return PlaybackPosition{}, false, nil
	}
	if err != nil {
		return PlaybackPosition{}, false, err
	}
	return p, true, nil
}

// ClearPlaybackPosition forgets a place, which is what "start over" means and
// what finishing a video does.
func (s *Store) ClearPlaybackPosition(peerKey string, msgID int) error {
	_, err := s.db.Exec(`DELETE FROM playback_positions WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID)
	return err
}
