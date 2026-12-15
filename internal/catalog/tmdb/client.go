// Package tmdb provides opt-in title lookup against The Movie Database.
package tmdb

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var (
	ErrCredential  = errors.New("TMDB rejected the credential. Check it in Settings.")
	ErrRateLimit   = errors.New("TMDB is busy. Wait a moment and try again.")
	ErrUnavailable = errors.New("TMDB is temporarily unavailable.")
	keyPattern     = regexp.MustCompile(`^[a-fA-F0-9]{32}$`)
	tokenPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`)
)

func ValidCredential(value string) bool {
	return len(value) <= 1024 && (keyPattern.MatchString(value) || tokenPattern.MatchString(value))
}

type Client struct {
	base string
	http *http.Client
}

func New() *Client {
	return &Client{base: "https://api.themoviedb.org/3", http: &http.Client{
		Timeout:       7 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

type Candidate struct {
	ID            int64  `json:"id"`
	Title         string `json:"title"`
	OriginalTitle string `json:"original_title,omitempty"`
	Year          int    `json:"year,omitempty"`
	Overview      string `json:"overview,omitempty"`
}

func clean(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > max {
		return string([]rune(s)[:max])
	}
	return s
}

func (c *Client) Search(ctx context.Context, credential, kind, query, lang string, year int) ([]Candidate, error) {
	if !ValidCredential(credential) {
		return nil, ErrCredential
	}
	query = clean(query, 150)
	if query == "" || (kind != "movie" && kind != "tv") {
		return nil, errors.New("A title and a movie or TV type are required.")
	}
	params := url.Values{"query": {query}, "include_adult": {"false"}, "language": {"en-US"}}
	if lang == "ar" {
		params.Set("language", "ar")
	}
	if year >= 1000 && year <= 9999 {
		params.Set("year", strconv.Itoa(year))
	}
	if keyPattern.MatchString(credential) {
		params.Set("api_key", credential)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/search/"+kind+"?"+params.Encode(), nil)
	if err != nil {
		return nil, ErrUnavailable
	}
	req.Header.Set("Accept", "application/json")
	if !keyPattern.MatchString(credential) {
		req.Header.Set("Authorization", "Bearer "+credential)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return nil, ErrCredential
	case http.StatusTooManyRequests:
		return nil, ErrRateLimit
	default:
		return nil, ErrUnavailable
	}
	var payload struct {
		Results []struct {
			ID            int64  `json:"id"`
			Adult         bool   `json:"adult"`
			Title         string `json:"title"`
			Name          string `json:"name"`
			OriginalTitle string `json:"original_title"`
			OriginalName  string `json:"original_name"`
			Release       string `json:"release_date"`
			Air           string `json:"first_air_date"`
			Overview      string `json:"overview"`
		} `json:"results"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload) != nil {
		return nil, ErrUnavailable
	}
	out := make([]Candidate, 0, 8)
	for _, item := range payload.Results {
		if item.Adult || item.ID <= 0 {
			continue
		}
		name, original, date := item.Title, item.OriginalTitle, item.Release
		if kind == "tv" {
			name, original, date = item.Name, item.OriginalName, item.Air
		}
		row := Candidate{ID: item.ID, Title: clean(name, 180), OriginalTitle: clean(original, 180), Overview: clean(item.Overview, 420)}
		if len(date) >= 4 {
			row.Year, _ = strconv.Atoi(date[:4])
		}
		if row.Title == "" {
			row.Title = row.OriginalTitle
		}
		if row.Title == "" {
			continue
		}
		out = append(out, row)
		if len(out) == 8 {
			break
		}
	}
	// Prefer exact names, including original-language titles, without ever
	// auto-confirming: two different releases can share a name.
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && exact(out[j], query) && !exact(out[j-1], query); j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out, nil
}

func exact(candidate Candidate, query string) bool {
	normalize := func(s string) string {
		return strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsNumber(r) {
				return unicode.ToLower(r)
			}
			return -1
		}, s)
	}
	q := normalize(query)
	return q != "" && (normalize(candidate.Title) == q || normalize(candidate.OriginalTitle) == q)
}
