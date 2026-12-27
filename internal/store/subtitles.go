package store

import "time"

// VaultSubtitle is one subtitle file posted beside an episode.
//
// It is its own row rather than a field on the episode because it is its own
// message: a channel posts the file separately, sometimes days later, and the
// same episode can carry Arabic and English beside it. What makes it useful is
// the link, not the file: series, season and episode are parsed from the name
// the same way a video's are, so the Vault can say which episodes have one.
type VaultSubtitle struct {
	PeerKey    string `json:"peer_key"`
	MsgID      int    `json:"msg_id"`
	SeriesKey  string `json:"series_key"`
	Title      string `json:"title"`
	Season     int    `json:"season"`
	Episode    int    `json:"episode"`
	EpisodeEnd int    `json:"episode_end"`
	// Language is read from the name when it says so - .ar., .ara., "arabic" -
	// and left empty when it does not: a guess about a language is worse than
	// no label, because it would be shown as a fact beside the file.
	Language string `json:"language"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	FileID   int64  `json:"file_id"`
	ParsedAt int64  `json:"parsed_at"`
}

// PutVaultSubtitle records a subtitle file. A rescan of the same message
// replaces the row rather than doubling it, the same way a video item does.
func (s *Store) PutVaultSubtitle(sub VaultSubtitle) error {
	sub.ParsedAt = time.Now().Unix()
	_, err := s.db.Exec(`
INSERT INTO vault_subtitles (peer_key, msg_id, series_key, title, season, episode, episode_end, language, name, size, file_id, parsed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(peer_key, msg_id) DO UPDATE SET
  series_key = excluded.series_key, title = excluded.title, season = excluded.season,
  episode = excluded.episode, episode_end = excluded.episode_end, language = excluded.language,
  name = excluded.name, size = excluded.size, file_id = excluded.file_id, parsed_at = excluded.parsed_at`,
		sub.PeerKey, sub.MsgID, sub.SeriesKey, sub.Title, sub.Season, sub.Episode, sub.EpisodeEnd,
		sub.Language, sub.Name, sub.Size, sub.FileID, sub.ParsedAt)
	return err
}

// DeleteVaultSubtitle forgets a subtitle recorded for one message. A message is
// one thing: when the same message is indexed as a video, the subtitle row it
// carried before is stale, and leaving it would keep the episode listed as
// having a subtitle that is no longer posted there.
func (s *Store) DeleteVaultSubtitle(peerKey string, msgID int) error {
	_, err := s.db.Exec(`DELETE FROM vault_subtitles WHERE peer_key = ? AND msg_id = ?`, peerKey, msgID)
	return err
}

// VaultSubtitles lists the subtitle files recorded for a channel.
func (s *Store) VaultSubtitles(peerKey string) ([]VaultSubtitle, error) {
	rows, err := s.db.Query(`SELECT peer_key, msg_id, series_key, title, season, episode, episode_end, language, name, size, file_id, parsed_at
FROM vault_subtitles WHERE peer_key = ? ORDER BY series_key, season, episode, language`, peerKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VaultSubtitle{}
	for rows.Next() {
		var sub VaultSubtitle
		if err := rows.Scan(&sub.PeerKey, &sub.MsgID, &sub.SeriesKey, &sub.Title, &sub.Season, &sub.Episode,
			&sub.EpisodeEnd, &sub.Language, &sub.Name, &sub.Size, &sub.FileID, &sub.ParsedAt); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}

// SubtitledEpisodes counts the distinct episodes of a series that have a
// subtitle, which is the number the Vault shows: one episode with two
// languages is one episode with a subtitle, not two.
func (s *Store) SubtitledEpisodes(peerKey, seriesKey string) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM (
  SELECT season, episode, episode_end FROM vault_subtitles
  WHERE peer_key = ? AND series_key = ? AND episode > 0
  GROUP BY season, episode, episode_end)`, peerKey, seriesKey).Scan(&n)
	return n, err
}
