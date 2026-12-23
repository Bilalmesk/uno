// Package update reads published release information without using Telegram
// credentials or fetching software from a URL supplied by the release body.
package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const apiRoot = "https://api.github.com/repos/Bilalmesk/uno/releases/"
const releaseRoot = "https://github.com/Bilalmesk/uno/releases/tag/"

type Release struct {
	Version string `json:"version"`
	URL     string `json:"url"`
	Notes   string `json:"notes"`
	// Published is the release date as GitHub states it, YYYY-MM-DD. The notes
	// dialog shows it beside the version, so the reader knows how old the page
	// they are reading is.
	Published string `json:"published"`
}

type CheckResult struct {
	Current   string   `json:"current"`
	Available *Release `json:"available,omitempty"`
}

type Client struct {
	http *http.Client
	root string
}

func NewClient() *Client {
	return &Client{
		http: &http.Client{
			Timeout:       6 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		root: apiRoot,
	}
}

func (c *Client) Check(ctx context.Context, current string) (CheckResult, error) {
	out := CheckResult{Current: current}
	installed, ok := version(current)
	if !ok {
		return out, errors.New("this Uno build does not have a stable release version")
	}
	r, rev, err := c.get(ctx, "latest")
	if err != nil {
		return out, err
	}
	if rev.newerThan(installed) {
		out.Available = &r
	}
	return out, nil
}

func (c *Client) Notes(ctx context.Context, current string) (Release, error) {
	installed, ok := version(current)
	if !ok {
		return Release{}, errors.New("this Uno build does not have a stable release version")
	}
	r, rev, err := c.get(ctx, "tags/v"+strings.TrimPrefix(current, "v"))
	if err == nil && rev != installed {
		return Release{}, errors.New("GitHub did not return this Uno version")
	}
	return r, err
}

type build [3]uint64

func version(raw string) (build, bool) {
	parts := strings.Split(strings.TrimPrefix(raw, "v"), ".")
	if len(parts) != 3 {
		return build{}, false
	}
	var out build
	for i, part := range parts {
		if part == "" || (len(part) > 1 && part[0] == '0') {
			return build{}, false
		}
		for _, c := range part {
			if c < '0' || c > '9' {
				return build{}, false
			}
		}
		n, err := strconv.ParseUint(part, 10, 32)
		if err != nil {
			return build{}, false
		}
		out[i] = n
	}
	return out, true
}

func (v build) newerThan(o build) bool {
	for i := range v {
		if v[i] != o[i] {
			return v[i] > o[i]
		}
	}
	return false
}

func (c *Client) get(ctx context.Context, path string) (Release, build, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.root+path, nil)
	if err != nil {
		return Release{}, build{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Uno Desktop release check")
	resp, err := c.http.Do(req)
	if err != nil {
		return Release{}, build{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Release{}, build{}, fmt.Errorf("GitHub release check: HTTP %d", resp.StatusCode)
	}
	const limit = 1 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) > limit {
		return Release{}, build{}, errors.New("could not read Uno release details")
	}
	var raw struct {
		Tag         string `json:"tag_name"`
		Body        string `json:"body"`
		Draft       bool   `json:"draft"`
		Prerelease  bool   `json:"prerelease"`
		PublishedAt string `json:"published_at"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return Release{}, build{}, errors.New("could not read Uno release details")
	}
	rev, ok := version(raw.Tag)
	if !ok || !strings.HasPrefix(raw.Tag, "v") || raw.Draft || raw.Prerelease {
		return Release{}, build{}, errors.New("GitHub did not return a published stable Uno release")
	}
	notes := releaseNotes(raw.Body)
	return Release{
		Version:   strings.TrimPrefix(raw.Tag, "v"),
		URL:       releaseRoot + raw.Tag,
		Notes:     notes,
		Published: publishedDate(raw.PublishedAt),
	}, rev, nil
}

const (
	notesLimit   = 12000
	summaryStart = "<!-- uno-whats-new:start -->"
	summaryEnd   = "<!-- uno-whats-new:end -->"
)

// releaseNotes returns what Uno shows inline. A body without markers keeps the
// whole trimmed body, capped as before. A body with markers contributes only
// one ordered, nonempty summary between standalone marker lines; malformed,
// repeated or oversized markers return no inline notes so the exact-version
// GitHub link remains the way to read the release. Markers are checked on the
// whole byte-bounded body before the display limit is applied.
func releaseNotes(body string) string {
	if !strings.Contains(body, summaryStart) && !strings.Contains(body, summaryEnd) {
		notes := []rune(strings.TrimSpace(body))
		if len(notes) > notesLimit {
			notes = append(notes[:notesLimit], '…')
		}
		return string(notes)
	}
	if strings.Count(body, summaryStart) != 1 || strings.Count(body, summaryEnd) != 1 {
		return ""
	}
	lines := strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n")
	start, end := -1, -1
	for i, line := range lines {
		switch strings.TrimSpace(line) {
		case summaryStart:
			start = i
		case summaryEnd:
			end = i
		}
	}
	if start < 0 || end < 0 || start >= end {
		return ""
	}
	summary := strings.TrimSpace(strings.Join(lines[start+1:end], "\n"))
	if summary == "" || len([]rune(summary)) > notesLimit {
		return ""
	}
	return summary
}

// publishedDate keeps the day of a GitHub timestamp and nothing else: the dialog
// shows a date, not a time in a timezone the reader is not in.
func publishedDate(stamp string) string {
	if len(stamp) < 10 || stamp[4] != '-' || stamp[7] != '-' {
		return ""
	}
	for i := 0; i < 10; i++ {
		if i == 4 || i == 7 {
			continue
		}
		if stamp[i] < '0' || stamp[i] > '9' {
			return ""
		}
	}
	return stamp[:10]
}
