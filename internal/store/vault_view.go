package store

import (
	"sort"
	"strings"
)

// VaultEpisode is one episode at one quality, as the window shows it.
type VaultEpisode struct {
	Episode    int    `json:"episode"`
	EpisodeEnd int    `json:"episode_end"`
	MsgID      int    `json:"msg_id"`
	FileID     int64  `json:"file_id"`
	Quality    string `json:"quality"`
	Source     string `json:"source"`
	HDR        bool   `json:"hdr"`
	Size       int64  `json:"size"`
}

// VaultSeason is one season with what is there and what is not.
type VaultSeason struct {
	Season    int            `json:"season"`
	Episodes  []VaultEpisode `json:"episodes"`
	Missing   []int          `json:"missing"`
	Qualities []string       `json:"qualities"`
}

// VaultSeries is a whole series as the window shows it: seasons in order,
// episodes in order, holes named, and the person's decision if there is one.
type VaultSeries struct {
	Key     string        `json:"key"`
	Title   string        `json:"title"`
	Year    int           `json:"year"`
	Seasons []VaultSeason `json:"seasons"`
	Match   *VaultMatch   `json:"match,omitempty"`
}

// VaultSeriesOf builds the grouped view for a channel.
//
// The grouping is done here rather than in the interface because it is the part
// that has rules: episodes in order, quality variants together, holes named
// only between the first and last episode present, and one entry per series key
// however the channel spelled the title.
func (s *Store) VaultSeriesOf(peerKey string) ([]VaultSeries, error) {
	items, err := s.VaultItems(peerKey)
	if err != nil {
		return nil, err
	}

	type seriesAcc struct {
		series  VaultSeries
		seasons map[int]*VaultSeason
	}
	order := []string{}
	byKey := map[string]*seriesAcc{}

	for _, it := range items {
		if it.SeriesKey == "" {
			continue
		}
		acc, ok := byKey[it.SeriesKey]
		if !ok {
			acc = &seriesAcc{
				series:  VaultSeries{Key: it.SeriesKey, Title: it.Title, Year: it.Year},
				seasons: map[int]*VaultSeason{},
			}
			byKey[it.SeriesKey] = acc
			order = append(order, it.SeriesKey)
		}
		// A film has no season and no episode; it is its own entry with season 0.
		season, ok := acc.seasons[it.Season]
		if !ok {
			season = &VaultSeason{Season: it.Season}
			acc.seasons[it.Season] = season
		}
		season.Episodes = append(season.Episodes, VaultEpisode{
			Episode: it.Episode, EpisodeEnd: it.EpisodeEnd, MsgID: it.MsgID, FileID: it.FileID,
			Quality: it.Quality, Source: it.Source, HDR: it.HDR, Size: it.Size,
		})
		if it.Quality != "" && !hasString(season.Qualities, it.Quality) {
			season.Qualities = append(season.Qualities, it.Quality)
		}
	}

	out := make([]VaultSeries, 0, len(order))
	for _, key := range order {
		acc := byKey[key]
		seasons := make([]VaultSeason, 0, len(acc.seasons))
		for _, season := range acc.seasons {
			sort.Slice(season.Episodes, func(i, j int) bool {
				if season.Episodes[i].Episode != season.Episodes[j].Episode {
					return season.Episodes[i].Episode < season.Episodes[j].Episode
				}
				return season.Episodes[i].Quality < season.Episodes[j].Quality
			})
			sort.Strings(season.Qualities)
			season.Missing = missingIn(season.Episodes)
			seasons = append(seasons, *season)
		}
		sort.Slice(seasons, func(i, j int) bool { return seasons[i].Season < seasons[j].Season })
		acc.series.Seasons = seasons
		if match, ok, _ := s.MatchOf(key); ok {
			acc.series.Match = &match
		}
		out = append(out, acc.series)
	}
	return out, nil
}

// missingIn names the episode numbers absent between the first and the last one
// present. A range post covers its span, so an episode inside it is not missing.
func missingIn(episodes []VaultEpisode) []int {
	present := map[int]bool{}
	max := 0
	for _, e := range episodes {
		if e.Episode <= 0 {
			continue
		}
		present[e.Episode] = true
		if e.EpisodeEnd > e.Episode {
			for n := e.Episode + 1; n <= e.EpisodeEnd; n++ {
				present[n] = true
			}
		}
		if e.EpisodeEnd > max {
			max = e.EpisodeEnd
		} else if e.Episode > max {
			max = e.Episode
		}
	}
	if max == 0 {
		return nil
	}
	first := 0
	for n := 1; n <= max; n++ {
		if present[n] {
			first = n
			break
		}
	}
	if first == 0 {
		return nil
	}
	var missing []int
	for n := first; n <= max; n++ {
		if !present[n] {
			missing = append(missing, n)
		}
	}
	return missing
}

func hasString(list []string, want string) bool {
	for _, s := range list {
		if strings.EqualFold(s, want) {
			return true
		}
	}
	return false
}
