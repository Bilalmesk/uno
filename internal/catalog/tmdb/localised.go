package tmdb

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"
)

// Every official spelling of one title, which is what makes the Arabic and
// English names of the same show recognisable without guessing at a
// translation. TMDb carries them under alternative_titles and translations;
// a name that appears in either is official, and a name that appears in
// neither is somebody else's guess.
type Names struct {
	ID      int64    `json:"id"`
	Kind    string   `json:"kind"`
	Title   string   `json:"title"`
	Local   string   `json:"local,omitempty"`
	Spelled []string `json:"spelled"`
}

const maxNames = 120

// CleanTitle is the same cleaning the vault applies to a caption title: no
// runs of spaces, nothing shorter than two characters, no bare numbers and no
// URLs. A name that cannot survive this is not a name.
func CleanTitle(text string) string {
	text = strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
	if len([]rune(text)) < 2 {
		return ""
	}
	if _, err := strconv.Atoi(text); err == nil {
		return ""
	}
	lower := strings.ToLower(text)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return ""
	}
	return text
}

// Normalise is what two spellings are compared as: case folded, tatweel
// dropped, the Arabic alef and yeh forms unified, and every mark that is not a
// letter or a number removed. It is deliberately not a translation - it makes
// "الحلقة" and "الحلقه" the same word, and leaves Arabic and English apart.
func Normalise(text string) string {
	var b strings.Builder
	for _, r := range text {
		switch {
		case r == '\u0640': // tatweel
			continue
		case r == '\u0623' || r == '\u0625' || r == '\u0622': // alef with hamza, alef with hamza below, alef with madda
			r = '\u0627'
		case r == '\u0649': // alef maksura
			r = '\u064A'
		case r == '\u0629': // teh marbuta
			r = '\u0647'
		case unicode.IsLetter(r) || unicode.IsNumber(r):
		default:
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

func hasArabic(s string) bool {
	for _, r := range s {
		if unicode.In(r, unicode.Arabic) {
			return true
		}
	}
	return false
}

func hasLatin(s string) bool {
	for _, r := range s {
		if unicode.In(r, unicode.Latin) {
			return true
		}
	}
	return false
}

// Similarity is the ratio of the longest common subsequence to the mean
// length, which is the shape of Python's SequenceMatcher ratio that the vault
// scripts use to score a name against a candidate. Titles are short, so the
// quadratic table costs nothing that matters.
func Similarity(a, b string) float64 {
	ra, rb := []rune(a), []rune(b)
	if len(ra) == 0 || len(rb) == 0 {
		return 0
	}
	if a == b {
		return 1
	}
	prev := make([]int, len(rb)+1)
	cur := make([]int, len(rb)+1)
	for i := 1; i <= len(ra); i++ {
		for j := 1; j <= len(rb); j++ {
			if ra[i-1] == rb[j-1] {
				cur[j] = prev[j-1] + 1
			} else if prev[j] >= cur[j-1] {
				cur[j] = prev[j]
			} else {
				cur[j] = cur[j-1]
			}
		}
		prev, cur = cur, prev
	}
	match := prev[len(rb)]
	return 2 * float64(match) / float64(len(ra)+len(rb))
}

// Verified is the rule a single name has to clear before it can be treated as
// this title: an exact spelling, or a close one long enough not to be a
// coincidence. A short single word is never enough - "الحب" and "Love" are not
// evidence of anything.
func Verified(score float64, query string) bool {
	if score >= 0.999 {
		return true
	}
	words := len(strings.Fields(query))
	if words < 2 && len([]rune(query)) < 10 {
		return false
	}
	return score >= 0.88
}

// SameShow decides whether two sets of official spellings are one show.
//
// The bar is deliberately high, because a wrong merge is worse than a split: a
// split is two rows a person can see and fix, a merge is one row that has
// silently lost a series. Two names are the same show when
//
//  1. they share an official spelling after normalisation - the Arabic name is
//     in the same entity's translations as the English one, which is the
//     bridge the vault scripts rely on; or
//  2. one is Arabic and the other Latin, and they score at least 0.88, which
//     catches a transliteration TMDb did not list. A single short word cannot
//     reach that bar across scripts, so "Love" and "الحب" stay apart.
//
// Everything else stays separate, and the reason says which rule failed so the
// interface can say why rather than guessing.
func SameShow(a, b []string) (bool, string) {
	if len(a) == 0 || len(b) == 0 {
		return false, "one of the two has no official spelling to compare"
	}
	best := 0.0
	bestPair := [2]string{}
	for _, left := range a {
		na := Normalise(left)
		if na == "" {
			continue
		}
		for _, right := range b {
			nb := Normalise(right)
			if nb == "" {
				continue
			}
			if na == nb {
				return true, "the same official spelling: " + left
			}
			if score := Similarity(na, nb); score > best {
				best, bestPair = score, [2]string{left, right}
			}
		}
	}
	if best >= 0.88 {
		// A short word cannot reach this bar across scripts: a transliteration
		// shares few characters with the Arabic it renders, so "Love" and "الحب"
		// score far below it. The bar itself is the guard, which is why there is
		// no separate short-name rule here - the one the scripts need exists
		// because they score a translation rather than a spelling.
		crossScript := (hasArabic(bestPair[0]) && hasLatin(bestPair[1])) || (hasLatin(bestPair[0]) && hasArabic(bestPair[1]))
		if crossScript {
			return true, "one Arabic name and one Latin name score " + strconv.FormatFloat(best, 'f', 2, 64) + ": " + bestPair[0] + " / " + bestPair[1]
		}
	}
	return false, "no shared official spelling, and the closest pair (" + bestPair[0] + " / " + bestPair[1] + ") scores " +
		strconv.FormatFloat(best, 'f', 2, 64)
}

type detailsPayload struct {
	Title             string `json:"title"`
	Name              string `json:"name"`
	OriginalTitle     string `json:"original_title"`
	OriginalName      string `json:"original_name"`
	AlternativeTitles struct {
		Results []struct {
			Title string `json:"title"`
		} `json:"results"`
	} `json:"alternative_titles"`
	Translations struct {
		Translations []struct {
			ISO  string `json:"iso_3166_1"`
			Lang string `json:"iso_639_1"`
			Data struct {
				Name  string `json:"name"`
				Title string `json:"title"`
			} `json:"data"`
		} `json:"translations"`
	} `json:"translations"`
}

// Spelled reads every official spelling out of a details payload, the way the
// vault scripts do: the two names TMDb leads with, every alternative title,
// and every translation's own title. Duplicates are dropped case-insensitively
// and the list is bounded, because a popular film can carry a hundred
// translations and none of them is worth an unbounded row.
func Spelled(payload detailsPayload) []string {
	out := make([]string, 0, 8)
	seen := map[string]bool{}
	add := func(value string) {
		cleaned := CleanTitle(value)
		if cleaned == "" {
			return
		}
		key := strings.ToLower(cleaned)
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, cleaned)
	}
	add(payload.Name)
	add(payload.Title)
	add(payload.OriginalName)
	add(payload.OriginalTitle)
	for _, entry := range payload.AlternativeTitles.Results {
		add(entry.Title)
	}
	for _, entry := range payload.Translations.Translations {
		add(entry.Data.Name)
		add(entry.Data.Title)
	}
	if len(out) > maxNames {
		out = out[:maxNames]
	}
	return out
}

// Details fetches one title's official spellings. The interface language is
// asked for first, so a series carries its Arabic name when TMDb has one, and
// the English name is kept as one of the spellings rather than replacing it.
func (c *Client) Details(ctx context.Context, credential, kind string, id int64, lang string) (Names, error) {
	if !ValidCredential(credential) {
		return Names{}, ErrCredential
	}
	if id <= 0 || (kind != "movie" && kind != "tv") {
		return Names{}, errors.New("A title id and a movie or TV type are required.")
	}
	language := "en-US"
	if lang == "ar" {
		language = "ar"
	}
	params := url.Values{
		"language":           {language},
		"append_to_response": {"alternative_titles,translations"},
	}
	body, err := c.fetch(ctx, credential, "/"+kind+"/"+strconv.FormatInt(id, 10), params)
	if err != nil {
		return Names{}, err
	}
	defer body.Close()
	var payload detailsPayload
	if json.NewDecoder(io.LimitReader(body, 1<<20)).Decode(&payload) != nil {
		return Names{}, ErrUnavailable
	}
	spelled := Spelled(payload)
	out := Names{ID: id, Kind: kind, Spelled: spelled}
	if payload.Title != "" {
		out.Title = CleanTitle(payload.Title)
	} else {
		out.Title = CleanTitle(payload.Name)
	}
	if language == "ar" {
		for _, entry := range payload.Translations.Translations {
			if entry.Lang != "ar" {
				continue
			}
			if local := CleanTitle(firstNonEmpty(entry.Data.Name, entry.Data.Title)); local != "" {
				out.Local = local
				break
			}
		}
	}
	if out.Title == "" && len(spelled) > 0 {
		out.Title = spelled[0]
	}
	return out, nil
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// fetch is the one place that talks to TMDb for a single document, so the
// credential, the redirect refusal and the status mapping are not re-invented
// for every endpoint that needs them.
func (c *Client) fetch(ctx context.Context, credential, path string, params url.Values) (io.ReadCloser, error) {
	if !ValidCredential(credential) {
		return nil, ErrCredential
	}
	if keyPattern.MatchString(credential) {
		params.Set("api_key", credential)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+path+"?"+params.Encode(), nil)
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
	switch resp.StatusCode {
	case http.StatusOK:
		return resp.Body, nil
	case http.StatusUnauthorized, http.StatusForbidden:
		resp.Body.Close()
		return nil, ErrCredential
	case http.StatusTooManyRequests:
		resp.Body.Close()
		return nil, ErrRateLimit
	default:
		resp.Body.Close()
		return nil, ErrUnavailable
	}
}
