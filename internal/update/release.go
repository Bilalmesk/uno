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
		Tag        string `json:"tag_name"`
		Body       string `json:"body"`
		Draft      bool   `json:"draft"`
		Prerelease bool   `json:"prerelease"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return Release{}, build{}, errors.New("could not read Uno release details")
	}
	rev, ok := version(raw.Tag)
	if !ok || !strings.HasPrefix(raw.Tag, "v") || raw.Draft || raw.Prerelease {
		return Release{}, build{}, errors.New("GitHub did not return a published stable Uno release")
	}
	notes := []rune(strings.TrimSpace(raw.Body))
	if len(notes) > 12000 {
		notes = append(notes[:12000], '…')
	}
	return Release{
		Version: strings.TrimPrefix(raw.Tag, "v"),
		URL:     releaseRoot + raw.Tag,
		Notes:   string(notes),
	}, rev, nil
}
