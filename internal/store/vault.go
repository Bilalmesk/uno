package store

import (
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"time"

	"uno/internal/titles"
)

// VaultItem is one thing a channel posted: an episode or a film, at one
// quality. It is what the parser read, kept as a row so a 20k-message channel
// is parsed once rather than every time it is opened.
type VaultItem struct {
	ID         int64   `json:"id"`
	PeerKey    string  `json:"peer_key"`
	MsgID      int     `json:"msg_id"`
	SeriesKey  string  `json:"series_key"`
	Title      string  `json:"title"`
	Year       int     `json:"year"`
	Season     int     `json:"season"`
	Episode    int     `json:"episode"`
	EpisodeEnd int     `json:"episode_end"`
	Quality    string  `json:"quality"`
	Source     string  `json:"source"`
	HDR        bool    `json:"hdr"`
	Size       int64   `json:"size"`
	Label      string  `json:"label"`
	FileID     int64   `json:"file_id"`
	Confidence float64 `json:"confidence"`
	ParsedAt   int64   `json:"parsed_at"`
}

// ScanState is how far a channel has been read.
type ScanState struct {
	PeerKey     string `json:"peer_key"`
	WatermarkID int    `json:"watermark_id"`
	ScannedAt   int64  `json:"scanned_at"`
	ScannedRows int    `json:"scanned_rows"`
	Complete    bool   `json:"complete"`
}

// VaultMatch is a decision about what a series actually is: a TMDb or IMDb id,
// written once when the person confirms it.
//
// It is a record, not a cache. The parser stays a guess; the confirmation is
// never recomputed, which is what makes a wrong parse fixable and a right one
// permanent.
type VaultMatch struct {
	SeriesKey string `json:"series_key"`
	TMDbID    int64  `json:"tmdb_id"`
	IMDbID    string `json:"imdb_id"`
	Title     string `json:"title"`
	// LocalTitle is the same title in Arabic, as TMDB spells it. It is stored
	// beside the title rather than replacing it: a series page in Arabic should
	// read in Arabic, and the English name is still the thing a person types
	// into a search box. Empty means no Arabic name is known, and the page then
	// shows the title it has rather than inventing one.
	LocalTitle string `json:"local_title,omitempty"`
	// MediaKind is 'tv' or 'movie', as the person confirmed it. It is part of
	// what a match is: TMDb numbers films and series in one space, so the id
	// alone cannot say which title a translation belongs to.
	MediaKind string `json:"kind,omitempty"`
	Year      int    `json:"year"`
	Confirmed  bool   `json:"confirmed"`
	UpdatedAt  int64  `json:"updated_at"`
}

// ScanStateOf returns how far a channel has been read, or a zero state.
func (s *Store) ScanStateOf(peerKey string) (ScanState, error) {
	var st ScanState
	st.PeerKey = peerKey
	err := s.db.QueryRow(`SELECT watermark_id, scanned_at, scanned_rows, complete FROM vault_scans WHERE peer_key = ?`, peerKey).
		Scan(&st.WatermarkID, &st.ScannedAt, &st.ScannedRows, &st.Complete)
	if errors.Is(err, sql.ErrNoRows) {
		return st, nil // never scanned is not an error
	}
	return st, err
}

// ScanStateAndCursor reads the watermark and its unfinished cursor in one
// SQLite statement. Separate reads could straddle FinishVaultScan's commit.
func (s *Store) ScanStateAndCursor(peerKey, cursorKey string) (ScanState, string, error) {
	st := ScanState{PeerKey: peerKey}
	var raw string
	err := s.db.QueryRow(`
SELECT COALESCE(v.watermark_id, 0), COALESCE(v.scanned_at, 0),
       COALESCE(v.scanned_rows, 0), COALESCE(v.complete, 0),
       COALESCE((SELECT cursor.v FROM kv AS cursor WHERE cursor.k = ?), '')
FROM (SELECT 1) AS anchor
LEFT JOIN vault_scans AS v ON v.peer_key = ?`, cursorKey, peerKey).
		Scan(&st.WatermarkID, &st.ScannedAt, &st.ScannedRows, &st.Complete, &raw)
	return st, raw, err
}

// FinishVaultScan commits a finished scan's watermark and clears its resume
// cursor in one transaction.
//
// The two belong together. A cursor that outlives its watermark starts the next
// scan at an offset whose floor is no longer the committed one, and a watermark
// that outlives its cursor leaves a scan resuming below what it has already
// parsed. Either order as two statements leaves a window where a crash produces
// one of those.
func (s *Store) FinishVaultScan(peerKey string, watermarkID, rows int, cursorKey string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`
INSERT INTO vault_scans (peer_key, watermark_id, scanned_at, scanned_rows, complete)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(peer_key) DO UPDATE SET
  watermark_id = MAX(vault_scans.watermark_id, excluded.watermark_id),
  scanned_at   = excluded.scanned_at,
  scanned_rows = vault_scans.scanned_rows + excluded.scanned_rows,
  complete     = excluded.complete`,
		peerKey, watermarkID, time.Now().Unix(), rows, true); err != nil {
		return fmt.Errorf("set scan watermark: %w", err)
	}
	if _, err := tx.Exec(`INSERT INTO kv (k, v) VALUES (?, '') ON CONFLICT(k) DO UPDATE SET v = ''`, cursorKey); err != nil {
		return fmt.Errorf("clear the scan cursor: %w", err)
	}
	return tx.Commit()
}

// VaultSeriesClusters builds the series clusterer from the series the vault
// already has.
//
// Nothing on this branch calls it, on purpose: a scan keeps the parser's own key
// for every row, because a fuzzy title match is not evidence that two posts are
// one series and it was writing wrong identities into source rows (#614). It is
// kept for the exact-document overlay in #615, which will group copies of one
// episode by verified provider identity rather than by a spelling, and will feed
// that identity to this clusterer.
func (s *Store) VaultSeriesClusters() (*titles.Clusters, error) {
	names, err := s.VaultSeriesNames()
	if err != nil {
		return nil, err
	}
	return titles.NewClusters(names), nil
}

// VaultSeriesNames lists the series the vault already groups rows under, with a
// spelling a person actually used. A scan resolves each parsed post against
// these, so a second copy of an episode joins its series instead of starting a
// new one. One query per scan, not one per post.
func (s *Store) VaultSeriesNames() ([]titles.Series, error) {
	rows, err := s.db.Query(`SELECT series_key, title, COUNT(*) AS uses
FROM vault_items WHERE series_key <> ''
GROUP BY series_key, title
ORDER BY series_key, uses DESC, title`)
	if err != nil {
		return nil, fmt.Errorf("list vault series: %w", err)
	}
	defer rows.Close()
	var out []titles.Series
	seen := map[string]bool{}
	for rows.Next() {
		var key, title string
		var uses int
		if err := rows.Scan(&key, &title, &uses); err != nil {
			return nil, fmt.Errorf("list vault series: %w", err)
		}
		if seen[key] {
			continue // the most used spelling is already the display title
		}
		seen[key] = true
		out = append(out, titles.Series{Key: key, Title: title})
	}
	return out, rows.Err()
}

// PutVaultItem records one parsed post. Scanning the same message again updates
// the row instead of adding a second one, so a re-scan cannot double a channel.
func (s *Store) PutVaultItem(it VaultItem) error {
	if it.ParsedAt == 0 {
		it.ParsedAt = time.Now().Unix()
	}
	_, err := s.db.Exec(`
INSERT INTO vault_items (peer_key, msg_id, series_key, title, year, season, episode, episode_end, quality, source, hdr, size, label, file_id, confidence, parsed_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(peer_key, msg_id, quality) DO UPDATE SET
  series_key = excluded.series_key, title = excluded.title, year = excluded.year,
  season = excluded.season, episode = excluded.episode, episode_end = excluded.episode_end,
  source = excluded.source, hdr = excluded.hdr, size = excluded.size,
  label = excluded.label, file_id = excluded.file_id,
  confidence = excluded.confidence, parsed_at = excluded.parsed_at`,
		it.PeerKey, it.MsgID, it.SeriesKey, it.Title, it.Year, it.Season, it.Episode, it.EpisodeEnd,
		it.Quality, it.Source, it.HDR, it.Size, it.Label, it.FileID, it.Confidence, it.ParsedAt)
	if err != nil {
		return fmt.Errorf("put vault item: %w", err)
	}
	return nil
}

// VaultDocument returns the original document ID and size for one exact
// indexed variant. Unlike JSON numbers, the database preserves all ID bits.
func (s *Store) VaultDocument(peerKey string, msgID int, quality string) (fileID, size int64, err error) {
	err = s.db.QueryRow(`SELECT file_id, size FROM vault_items
WHERE peer_key = ? AND msg_id = ? AND quality = ?`, peerKey, msgID, quality).Scan(&fileID, &size)
	return
}

// VaultItems returns everything parsed for a channel, in watch order.
func (s *Store) VaultItems(peerKey string) ([]VaultItem, error) {
	rows, err := s.db.Query(`
SELECT id, peer_key, msg_id, series_key, title, year, season, episode, episode_end, quality, source, hdr, size, label, file_id, confidence, parsed_at
FROM vault_items WHERE peer_key = ? ORDER BY series_key, season, episode, quality`, peerKey)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []VaultItem
	for rows.Next() {
		var it VaultItem
		if err := rows.Scan(&it.ID, &it.PeerKey, &it.MsgID, &it.SeriesKey, &it.Title, &it.Year, &it.Season, &it.Episode, &it.EpisodeEnd, &it.Quality, &it.Source, &it.HDR, &it.Size, &it.Label, &it.FileID, &it.Confidence, &it.ParsedAt); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// SetMatch records what a series really is. A confirmed match is never
// overwritten by an unconfirmed one: the person's decision outranks a later
// guess, which is the whole point of writing it down.
func (s *Store) SetMatch(m VaultMatch) error {
	m.UpdatedAt = time.Now().Unix()
	_, err := s.db.Exec(`
INSERT INTO vault_matches (series_key, tmdb_id, imdb_id, title, local_title, media_kind, year, confirmed, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(series_key) DO UPDATE SET
  tmdb_id    = CASE WHEN vault_matches.confirmed = 1 AND excluded.confirmed = 0 THEN vault_matches.tmdb_id ELSE excluded.tmdb_id END,
  imdb_id    = CASE WHEN vault_matches.confirmed = 1 AND excluded.confirmed = 0 THEN vault_matches.imdb_id ELSE excluded.imdb_id END,
  title      = CASE WHEN vault_matches.confirmed = 1 AND excluded.confirmed = 0 THEN vault_matches.title ELSE excluded.title END,
  -- An Arabic name belongs to the title it was fetched for. Keeping the old one
  -- when the same series is confirmed as something else would put the previous
  -- match's name on this one, so it survives only when the identity did not
  -- move; a fresh translation always wins.
  local_title = CASE
    WHEN vault_matches.confirmed = 1 AND excluded.confirmed = 0 THEN vault_matches.local_title
    WHEN excluded.local_title != '' THEN excluded.local_title
    WHEN vault_matches.tmdb_id = excluded.tmdb_id AND vault_matches.imdb_id = excluded.imdb_id
         AND vault_matches.media_kind = excluded.media_kind THEN vault_matches.local_title
    ELSE '' END,
  -- The kind is part of the identity too: a guess that decides this is a series
  -- must not relabel a person's confirmed film, and the Arabic name above is
  -- kept or dropped by the same comparison.
  media_kind = CASE WHEN vault_matches.confirmed = 1 AND excluded.confirmed = 0 THEN vault_matches.media_kind ELSE excluded.media_kind END,
  year       = CASE WHEN vault_matches.confirmed = 1 AND excluded.confirmed = 0 THEN vault_matches.year ELSE excluded.year END,
  confirmed  = MAX(vault_matches.confirmed, excluded.confirmed),
  updated_at = excluded.updated_at`,
		m.SeriesKey, m.TMDbID, m.IMDbID, m.Title, m.LocalTitle, m.MediaKind, m.Year, m.Confirmed, m.UpdatedAt)
	if err != nil {
		return fmt.Errorf("set match: %w", err)
	}
	return nil
}

// MatchOf returns what is recorded about a series.
func (s *Store) MatchOf(seriesKey string) (VaultMatch, bool, error) {
	var m VaultMatch
	err := s.db.QueryRow(`SELECT series_key, tmdb_id, imdb_id, title, local_title, media_kind, year, confirmed, updated_at FROM vault_matches WHERE series_key = ?`, seriesKey).
		Scan(&m.SeriesKey, &m.TMDbID, &m.IMDbID, &m.Title, &m.LocalTitle, &m.MediaKind, &m.Year, &m.Confirmed, &m.UpdatedAt)
	if err != nil {
		return VaultMatch{}, false, nil
	}
	return m, true, nil
}

// SeasonGap is an episode number the channel does not have.
type SeasonGap struct {
	Season  int   `json:"season"`
	Missing []int `json:"missing"`
}

// SeasonEpisode is one indexed variant of one episode, as a queue needs it:
// the message it came from, which episode it is, and what it would cost.
type SeasonEpisode struct {
	MsgID      int    `json:"msg_id"`
	Episode    int    `json:"episode"`
	EpisodeEnd int    `json:"episode_end"`
	Quality    string `json:"quality"`
	Title      string `json:"title"`
	Size       int64  `json:"size"`
	FileID     int64  `json:"file_id"`
}

// SeasonEpisodes returns one season's indexed variants at one quality, in
// episode order. It is what a whole-season download is built from: the queue
// needs the message ids and sizes, and the person needs to see the list before
// anything starts.
func (s *Store) SeasonEpisodes(peerKey, seriesKey string, season int, quality string) ([]SeasonEpisode, error) {
	rows, err := s.db.Query(`
SELECT msg_id, episode, episode_end, quality, title, size, file_id
FROM vault_items
WHERE peer_key = ? AND series_key = ? AND season = ? AND quality = ? AND episode > 0
ORDER BY episode`, peerKey, seriesKey, season, quality)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SeasonEpisode
	for rows.Next() {
		var e SeasonEpisode
		if err := rows.Scan(&e.MsgID, &e.Episode, &e.EpisodeEnd, &e.Quality, &e.Title, &e.Size, &e.FileID); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// MissingEpisodes lists the holes in a series: between the first and the last
// episode the channel does have, which numbers are absent. It says nothing
// past the last one, because a series still airing is not missing its future.
func (s *Store) MissingEpisodes(peerKey, seriesKey string) ([]SeasonGap, error) {
	items, err := s.VaultItems(peerKey)
	if err != nil {
		return nil, err
	}
	present := map[int]map[int]bool{}
	maxEp := map[int]int{}
	for _, it := range items {
		if it.SeriesKey != seriesKey || it.Episode == 0 {
			continue
		}
		if present[it.Season] == nil {
			present[it.Season] = map[int]bool{}
		}
		present[it.Season][it.Episode] = true
		if it.EpisodeEnd > it.Episode {
			for e := it.Episode + 1; e <= it.EpisodeEnd; e++ {
				present[it.Season][e] = true
			}
		}
		if it.Episode > maxEp[it.Season] {
			maxEp[it.Season] = it.Episode
		}
		if it.EpisodeEnd > maxEp[it.Season] {
			maxEp[it.Season] = it.EpisodeEnd
		}
	}
	seasons := make([]int, 0, len(present))
	for s := range present {
		seasons = append(seasons, s)
	}
	sort.Ints(seasons)

	var out []SeasonGap
	for _, s := range seasons {
		first := 0
		for e := 1; e <= maxEp[s]; e++ {
			if present[s][e] {
				first = e
				break
			}
		}
		if first == 0 {
			continue
		}
		var missing []int
		for e := first; e <= maxEp[s]; e++ {
			if !present[s][e] {
				missing = append(missing, e)
			}
		}
		if len(missing) > 0 {
			out = append(out, SeasonGap{Season: s, Missing: missing})
		}
	}
	return out, nil
}

// NextEpisode is the episode after this message in the same series: it is what
// the player offers when one ends, so a channel series is watched in order
// instead of one file at a time. A message that is not a series episode, or the
// last one there is, has no next.
func (s *Store) NextEpisode(peerKey string, msgID int) (SeasonEpisode, string, int, bool, error) {
	var seriesKey, quality string
	var season, episode, episodeEnd, year int
	err := s.db.QueryRow(`SELECT series_key, season, episode, episode_end, year, quality FROM vault_items
WHERE peer_key = ? AND msg_id = ? AND episode > 0
ORDER BY quality = '' LIMIT 1`, peerKey, msgID).Scan(&seriesKey, &season, &episode, &episodeEnd, &year, &quality)
	if errors.Is(err, sql.ErrNoRows) {
		return SeasonEpisode{}, "", 0, false, nil
	}
	if err != nil {
		return SeasonEpisode{}, "", 0, false, err
	}
	// One post can carry a range of episodes, so the episode after this one
	// starts after the last episode this file holds: a file covering 1 to 3 is
	// followed by 4, not by 2, which is inside the file already being watched.
	last := episode
	if episodeEnd > last {
		last = episodeEnd
	}
	// The episode order comes first and the quality only breaks the tie within
	// one episode: an episode posted at 720p while the rest of the season is
	// 1080p is still the next episode, and skipping it for a later one at the
	// same quality would be the run losing an episode.
	// The series key is the parser's, and a parser reads a title, not a
	// production: two shows called the same thing are one key. A year both rows
	// carry is the identity that keeps a run inside the show being watched, so a
	// next episode from another year is another series and is not offered. A row
	// with no year cannot say, and keeps the loose match rather than losing the
	// run over a fact the channel never posted.
	var next SeasonEpisode
	var nextSeason int
	err = s.db.QueryRow(`SELECT msg_id, episode, episode_end, quality, title, size, file_id, season
FROM vault_items
WHERE peer_key = ? AND series_key = ? AND episode > 0
  AND (? = 0 OR year = 0 OR year = ?)
  AND (season > ? OR (season = ? AND episode > ?))
ORDER BY season, episode, quality = ? DESC, quality = '' LIMIT 1`,
		peerKey, seriesKey, year, year, season, season, last, quality).
		Scan(&next.MsgID, &next.Episode, &next.EpisodeEnd, &next.Quality, &next.Title, &next.Size, &next.FileID, &nextSeason)
	if errors.Is(err, sql.ErrNoRows) {
		return SeasonEpisode{}, seriesKey, season, false, nil
	}
	if err != nil {
		return SeasonEpisode{}, seriesKey, season, false, err
	}
	// Two different files at the same episode and quality are two candidates,
	// not one answer. A countdown that picks one of them chooses for the person
	// between two things it cannot tell apart, so it offers nothing instead.
	var ties int
	if err := s.db.QueryRow(`SELECT COUNT(DISTINCT msg_id) FROM vault_items
WHERE peer_key = ? AND series_key = ? AND season = ? AND episode = ? AND quality = ?
  AND (? = 0 OR year = 0 OR year = ?)`,
		peerKey, seriesKey, nextSeason, next.Episode, next.Quality, year, year).Scan(&ties); err != nil {
		return SeasonEpisode{}, seriesKey, season, false, err
	}
	if ties > 1 {
		return SeasonEpisode{}, seriesKey, season, false, nil
	}
	return next, seriesKey, nextSeason, true, nil
}
