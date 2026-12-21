// Package catalog reads what a channel's captions and file names actually say
// about a series or a film.
//
// Nothing here talks to Telegram or to the network: it takes text and returns
// what it could read, with a confidence. The point of keeping it pure is that
// every rule can be tested against a caption a real channel posted, and the
// rules can be argued with. A parse is a guess, so the caller keeps the guess
// only until the person confirms it, and the confirmation is what is stored.
//
// The Arabic side is the reason this exists. Every tool in this space reads
// Latin scene names and stops there, so a channel that writes
// "مسلسل أوراق الموت الموسم الاول الحلقة 6" is invisible to all of them.
package catalog

import (
	"regexp"
	"strconv"
	"strings"
)

// Kinds of thing a post can be.
const (
	KindMovie   = "movie"
	KindEpisode = "episode"
	KindUnknown = "unknown"
)

// Item is what one caption or file name said.
type Item struct {
	Kind       string  `json:"kind"`
	Title      string  `json:"title"`
	Year       int     `json:"year"`
	Season     int     `json:"season"`
	Episode    int     `json:"episode"`
	EpisodeEnd int     `json:"episode_end"` // a range like الحلقه 21و22
	Quality    string  `json:"quality"`     // 1080p, 720p, 4K
	Source     string  `json:"source"`      // WEB-DL, BluRay, HDTV
	HDR        bool    `json:"hdr"`
	Confidence float64 `json:"confidence"`
}

// A year in a title, but not a resolution or an episode number.
var yearRE = regexp.MustCompile(`(?:^|[^\d])((?:19|20)\d{2})(?:[^\d]|$)`)

// Latin season and episode: S01E04, S01 E01-E13, 1x04.
var (
	// The range endpoint ends at a word boundary, so "S01E07 - 720p" keeps its
	// resolution instead of reading a pack that ends at episode 720.
	latinPairRE   = regexp.MustCompile(`(?i)\bS(\d{1,2})\s*[._-]?\s*E(\d{1,4})(?:\s*[-–]\s*E?(\d{1,4})\b)?`)
	latinXRE      = regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{1,4})\b`)
	latinSeasonRE = regexp.MustCompile(`(?i)\bseason\s*(\d{1,2})\b`)
	latinEpRE     = regexp.MustCompile(`(?i)\bepisode\s*(\d{1,4})\b`)
)

// Arabic season and episode. The marker is spelled with and without the taa
// marbuta, with tatweel inside the word, and with any spacing or punctuation
// after it, because channels write all of those.
var (
	// الحلقة, الحلقه, حلقــــة, حلقات. The range form is read separately because
	// Go's regexp has no lookahead, and the lookahead is what stops
	// "الحلقة 7 - 1080p" from becoming episode 7 to 1080.
	// The trailing range is part of the episode label: "الحلقة 14 - 15" is one
	// label for two episodes, and the 15 is not part of the name.
	arabicEpisodeRE = regexp.MustCompile(`(?:الحلق[ةه]|حلق[ةه]|حلقات)\s*[:：.\-–—]?\s*["«【〖\[]?\s*(\d{1,3})(?:\s*[-–—]\s*\d{1,3})?`)
	arabicRangeRE   = regexp.MustCompile(`^\s*(?:و|[-–+,])\s*(?:الحلق[ةه]|حلق[ةه])?\s*(\d{1,3})`)
	// The "و22" half of a range, for when the title is cleaned.
	arabicRangeTailRE = regexp.MustCompile(`\s+و\d{1,3}\b`)
	// الموسم الاول / الموسم 3 / موسم 2
	arabicSeasonRE = regexp.MustCompile(`(?:الموسم|موسم)\s*[:：.\-]?\s*(?:ال)?\s*([\p{Arabic}]{3,10}|\d{1,2})`)
)

// Arabic ordinals for seasons, which channels use as often as digits.
var arabicOrdinals = map[string]int{
	"الاول": 1, "الأول": 1, "اول": 1,
	"الثاني": 2, "الثانى": 2, "ثاني": 2,
	"الثالث": 3, "ثالث": 3,
	"الرابع": 4, "رابع": 4,
	"الخامس": 5, "خامس": 5,
	"السادس": 6, "سادس": 6,
	"السابع": 7, "سابع": 7,
	"الثامن": 8, "ثامن": 8,
	"التاسع": 9, "تاسع": 9,
	"العاشر": 10, "عاشر": 10,
}

// Words that mark a film, a series, or a translation, and so are not the title.
var noiseWords = []string{
	"فيلم", "مسلسل", "مسلسلات", "حلقة", "الحلقة", "الحلقه", "الموسم", "موسم",
	"مترجم", "مترجمة", "مدبلج", "مدبلجة", "كامل", "كاملة", "جودة", "جوده", "دقة",
	"افلام", "أفلام", "series", "movie", "film", "episode", "season", "complete",
	"webrip", "web-dl", "webdl", "bluray", "blu-ray", "brrip", "hdtv", "dvdrip",
	"remux", "x264", "x265", "h264", "h265", "hevc", "aac", "ac3", "dts",
	"1080p", "720p", "2160p", "480p", "360p", "240p", "4k", "8k", "uhd", "fhd",
	"hdr", "hdr10", "dv", "sub", "subs", "multi",
	"mkv", "mp4", "avi", "mov", "m4v", "srt", "ass", "vtt", "rar", "zip",
	"001", "002", "group", "proper", "repack", "dubbed", "hardsub", "softsub",
}

var noiseList = func() map[string]bool {
	m := make(map[string]bool, len(noiseWords))
	for _, w := range noiseWords {
		m[w] = true
	}
	return m
}()

var (
	resolutionRE = regexp.MustCompile(`(?i)\b(2160p|1440p|1080p|720p|576p|540p|480p|360p|240p|4k|8k|uhd|fhd)\b`)
	sourceRE     = regexp.MustCompile(`(?i)\b(blu[\s._-]*ray|brrip|bdrip|web[\s._-]*dl|webrip|hdtv|dvdrip|dvdscr|remux)\b`)
	hdrRE        = regexp.MustCompile(`(?i)\b(hdr10\+?|hdr|dolby[\s._-]*vision)\b`)
	bracketRE    = regexp.MustCompile(`[\[\]【】〖〗(){}«»]`)
	separatorRE  = regexp.MustCompile(`[._|/\\]+`)
	spaceRE      = regexp.MustCompile(`\s+`)
)

// Parse reads one caption and the file name beside it. Either may be empty.
func Parse(caption, fileName string) Item {
	text := normalizeDigits(caption + " " + fileName)
	item := Item{Kind: KindUnknown}

	// Quality first: those tokens are removed before the title is read, so
	// "1080p" never ends up in a title and "1080" never looks like an episode.
	if m := resolutionRE.FindString(text); m != "" {
		item.Quality = strings.ToLower(m)
	}
	if m := sourceRE.FindString(text); m != "" {
		item.Source = strings.ToUpper(strings.Join(strings.Fields(m), "-"))
	}
	item.HDR = hdrRE.MatchString(text)

	if m := yearRE.FindStringSubmatch(text); m != nil {
		item.Year, _ = strconv.Atoi(m[1])
	}

	// Latin forms are unambiguous, so they win over the Arabic ones.
	if m := latinPairRE.FindStringSubmatch(text); m != nil {
		item.Season, _ = strconv.Atoi(m[1])
		item.Episode, _ = strconv.Atoi(m[2])
		if m[3] != "" {
			item.EpisodeEnd, _ = strconv.Atoi(m[3])
		}
		item.Kind = KindEpisode
		item.Confidence = 0.95
	} else if m := latinXRE.FindStringSubmatch(text); m != nil {
		item.Season, _ = strconv.Atoi(m[1])
		item.Episode, _ = strconv.Atoi(m[2])
		item.Kind = KindEpisode
		item.Confidence = 0.9
	} else if loc := arabicEpisodeRE.FindStringSubmatchIndex(text); loc != nil {
		item.Episode, _ = strconv.Atoi(text[loc[2]:loc[3]])
		// The range is read from just after the first number, because the
		// episode label itself now also matches the range that follows it.
		item.EpisodeEnd = arabicRangeEnd(text[loc[3]:])
		item.Kind = KindEpisode
		item.Confidence = 0.9
		if m := arabicSeasonRE.FindStringSubmatch(text); m != nil {
			if n, ok := seasonNumber(m[1]); ok {
				item.Season = n
				item.Confidence = 0.95
			}
		}
	} else {
		if m := latinSeasonRE.FindStringSubmatch(text); m != nil {
			item.Season, _ = strconv.Atoi(m[1])
		}
		if m := latinEpRE.FindStringSubmatch(text); m != nil {
			item.Episode, _ = strconv.Atoi(m[1])
			item.Kind = KindEpisode
			item.Confidence = 0.85
		}
		if item.Kind != KindEpisode {
			if m := arabicSeasonRE.FindStringSubmatch(text); m != nil {
				if n, ok := seasonNumber(m[1]); ok {
					item.Season = n
					item.Confidence = 0.6
				}
			}
		}
	}

	item.Title = titleOf(text)
	if item.Kind == KindUnknown && item.Title != "" {
		// A year and a title with no episode markers reads as a film.
		if item.Year > 0 {
			item.Kind = KindMovie
			item.Confidence = 0.6
		} else {
			item.Confidence = 0.3
		}
	}
	return item
}

// arabicRangeEnd reads the second episode of "الحلقه 21و22" or "الحلقة 14 - 15"
// and refuses the number when it is really the start of something else: a
// resolution ("7 - 1080p"), a year, or a longer number.
func arabicRangeEnd(rest string) int {
	m := arabicRangeRE.FindStringSubmatchIndex(rest)
	if m == nil {
		return 0
	}
	after := rest[m[1]:]
	if after != "" {
		switch c := after[0]; {
		case c >= '0' && c <= '9':
			return 0
		case c == 'p' || c == 'P':
			return 0
		}
	}
	n, err := strconv.Atoi(rest[m[2]:m[3]])
	if err != nil {
		return 0
	}
	return n
}

// seasonNumber reads a season written as a digit or as an Arabic ordinal.
func seasonNumber(raw string) (int, bool) {
	raw = strings.TrimSpace(raw)
	if n, err := strconv.Atoi(raw); err == nil && n > 0 {
		return n, true
	}
	word := strings.TrimPrefix(strings.TrimSpace(raw), "ال")
	if n, ok := arabicOrdinals[word]; ok {
		return n, true
	}
	if n, ok := arabicOrdinals[raw]; ok {
		return n, true
	}
	return 0, false
}

// titleOf is the part of the line that names the thing: the words that are not
// a marker, a quality token, a year or punctuation.
// cutAtMarker keeps the part of a caption before the first token that says the
// title has ended: a year, a resolution, a source, a codec, a channel handle, a
// link, or a bare number. Without it a caption's plot line, its channel name and
// its release group are all dragged into the film's name - "The Gift" became
// "The Gift YTS", "The Gift @chan" and "The Gift قصة مشوق" - which is the defect
// this function exists for.
func cutAtMarker(text string) string {
	words := strings.Fields(text)
	for i, word := range words {
		trimmed := strings.ToLower(strings.Trim(word, "[](){}«»-–—:،,."))
		if trimmed == "" || i == 0 || !markerToken(trimmed) {
			continue
		}
		// A number inside a title is not a marker by itself: 1917 and The 100
		// are the names of a film and a series, and Blade Runner 2049 keeps its
		// number. It ends the title only when it reads as a year, or when what
		// follows it is a release marker rather than more of the name.
		if _, isNumber := numberValue(trimmed); isNumber {
			next, hasNext := "", false
			if i+1 < len(words) {
				next = strings.ToLower(strings.Trim(words[i+1], "[](){}«»-–—:،,."))
				hasNext = next != ""
			}
			if looksLikeYear(trimmed) {
				if _, nextIsYear := numberValue(next); hasNext && nextIsYear && looksLikeYear(next) {
					continue
				}
			} else if !hasNext || !markerToken(next) || looksLikeYear(next) {
				continue
			}
		}
		return strings.Join(words[:i], " ")
	}
	return text
}

// numberValue reports the integer a bare number spells, and whether the word is
// a bare number at all. "1080p" is not one; "1080" is.
func numberValue(word string) (int, bool) {
	if word == "" {
		return 0, false
	}
	n, err := strconv.Atoi(word)
	if err != nil {
		return 0, false
	}
	return n, true
}

// looksLikeYear reports whether a bare number reads as a release year. A title
// can still be a year - 1917 is - which is why the caller only uses this for a
// number that is not the first word of the name.
func looksLikeYear(word string) bool {
	n, ok := numberValue(word)
	return ok && len(word) == 4 && n >= 1900 && n <= 2099
}

func markerToken(word string) bool {
	if yearRE.MatchString(word) || resolutionRE.MatchString(word) ||
		sourceRE.MatchString(word) || hdrRE.MatchString(word) {
		return true
	}
	if strings.HasPrefix(word, "@") || strings.Contains(word, "t.me/") || strings.HasPrefix(word, "http") {
		return true
	}
	if _, err := strconv.Atoi(word); err == nil {
		return true
	}
	for _, prefix := range []string{
		"x264", "x265", "h264", "h265", "hevc", "avc", "10bit", "8bit",
		"imdb", "ddp", "aac", "ac3", "yts", "webrip", "hdtv", "dvdrip",
		"bluray", "brrip", "remux", "web-dl",
	} {
		if strings.HasPrefix(word, prefix) {
			return true
		}
	}
	return false
}

// dropLeadingLabel removes a word that labels the message rather than naming
// the film: "Movie: The Gift" and "فيلم الهدية" both name The Gift.
func dropLeadingLabel(words []string) []string {
	for len(words) > 0 {
		first := strings.ToLower(strings.Trim(words[0], "[](){}«»-–—:،,."))
		if first == "movie" || first == "film" || first == "فيلم" || first == "مسلسل" || first == "series" {
			words = words[1:]
			continue
		}
		break
	}
	return words
}

func titleOf(text string) string {
	// A caption writes its numbers in either script, and the marker cut needs
	// to see a year before it can stop at it.
	cleaned := normalizeDigits(text)
	cleaned = bracketRE.ReplaceAllString(cleaned, " ")
	cleaned = separatorRE.ReplaceAllString(cleaned, " ")
	cleaned = cutAtMarker(cleaned)
	cleaned = separatorRE.ReplaceAllString(cleaned, " ")
	cleaned = latinPairRE.ReplaceAllString(cleaned, " ")
	cleaned = latinXRE.ReplaceAllString(cleaned, " ")
	cleaned = latinSeasonRE.ReplaceAllString(cleaned, " ")
	cleaned = latinEpRE.ReplaceAllString(cleaned, " ")
	cleaned = arabicEpisodeRE.ReplaceAllString(cleaned, " ")
	cleaned = arabicRangeTailRE.ReplaceAllString(cleaned, " ")
	cleaned = arabicSeasonRE.ReplaceAllString(cleaned, " ")
	cleaned = resolutionRE.ReplaceAllString(cleaned, " ")
	cleaned = sourceRE.ReplaceAllString(cleaned, " ")
	cleaned = hdrRE.ReplaceAllString(cleaned, " ")
	// No year pass here: cutAtMarker has already ended the title at a release
	// year, and a year that survives it is part of the name - 1917, or the 2049
	// in Blade Runner 2049 - so removing it here would delete the title.
	cleaned = spaceRE.ReplaceAllString(cleaned, " ")

	words := strings.Fields(cleaned)
	kept := make([]string, 0, len(words))
	for _, w := range words {
		lower := strings.ToLower(strings.Trim(w, "-–—:،,."))
		if lower == "" || isNoise(lower) {
			continue
		}
		kept = append(kept, strings.Trim(w, "-–—:،,."))
	}
	kept = dropLeadingLabel(kept)
	kept = dropTrailingLanguage(kept)
	// Long captions carry a description after the title; the title is at the
	// front, so a run of more than eight words is cut there.
	if len(kept) > 8 {
		kept = kept[:8]
	}
	// A hashtag names the film as well as a bare word does: "#Dune 2024" is
	// Dune, not "#Dune".
	title := strings.TrimSpace(strings.TrimLeft(strings.Join(kept, " "), "#"))
	if title != "" {
		return title
	}
	// An empty title is not an answer: the filters above dropped everything,
	// which says the caption was unusual, not that the film has no name. Fall
	// back to the cleaned caption rather than to nothing, and never to a word
	// the app invented - a caller that gets "" knows there is no name and can
	// keep the name the file arrived with.
	if fallback := nameWords(cleaned); fallback != "" {
		return fallback
	}
	return ""
}

// nameWords is the first few words of a cleaned caption, used only when the
// title filters removed everything. A caption that is nothing but release
// markers has no name in it, and says so with an empty result.
func nameWords(cleaned string) string {
	words := strings.Fields(cleaned)
	named := false
	for _, w := range words {
		lower := strings.ToLower(strings.Trim(w, "[](){}«»-–—:،,."))
		if lower == "" || isNoise(lower) || strings.HasPrefix(lower, "@") {
			continue
		}
		named = true
		break
	}
	if !named {
		return ""
	}
	if len(words) > 8 {
		words = words[:8]
	}
	return strings.TrimSpace(strings.TrimLeft(strings.Join(words, " "), "#"))
}

func isNoise(word string) bool {
	if noiseList[word] {
		return true
	}
	// A release group is glued together with hyphens ("x265-GROUP"), and every
	// part of it is noise, so the whole token goes.
	if strings.Contains(word, "-") {
		all := true
		for _, part := range strings.Split(word, "-") {
			if part == "" {
				continue
			}
			if !noiseList[part] {
				all = false
				break
			}
		}
		if all {
			return true
		}
	}
	return false
}

// normalizeDigits turns Arabic-Indic and Persian digits into ASCII, because a
// channel writes الحلقة ١٢ as often as الحلقة 12.
func normalizeDigits(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r >= '٠' && r <= '٩': // Arabic-Indic
			b.WriteRune('0' + (r - '٠'))
		case r >= '۰' && r <= '۹': // Persian
			b.WriteRune('0' + (r - '۰'))
		case r == '\u0640': // tatweel: حلقــــة is still حلقة
			continue
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// dropTrailingLanguage removes the words that say what language or subtitles a
// file carries. They sit after the title and are not part of it, but they are
// only noise at the end: "The English Patient" keeps its English.
func dropTrailingLanguage(words []string) []string {
	language := map[string]bool{
		"arabic": true, "english": true, "french": true, "spanish": true,
		"sub": true, "subs": true, "subtitle": true, "subtitles": true, "multi": true,
		"مترجم": true, "مترجمة": true, "مدبلج": true, "مدبلجة": true, "عربي": true,
		"انجليزي": true, "إنجليزي": true, "فرنسي": true,
	}
	for len(words) > 1 {
		raw := strings.Trim(words[len(words)-1], "[](){}«»-–—:،,.")
		lower := strings.ToLower(raw)
		if !language[lower] {
			break
		}
		// A tag is written the way a tag is written - "arabic", "subs". A title
		// word keeps its capital: "Johnny English" is a film, and cutting its
		// second word leaves a name that matches nothing.
		if raw != lower {
			break
		}
		words = words[:len(words)-1]
	}
	return words
}
