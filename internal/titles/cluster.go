package titles

import "strings"

// Threshold is how alike two keys must be to be one series. It follows the
// person's own registry: high enough that two different shows are not fused,
// low enough that a channel's spelling drift lands in one cluster. A duplicate
// entry is easier to fix than two shows merged into one.
const Threshold = 0.84

// Series is one series already in the vault, as the clusterer sees it.
type Series struct {
	Key   string // what the rows are grouped by
	Title string // a spelling a person actually used
}

// Clusters maps the spellings a channel uses onto the series that already
// exist, so a second copy of an episode joins its series instead of starting a
// new one.
//
// Nothing calls it on this branch. The scan used to, and that was wrong: an
// edit-distance match is not evidence that two posts are one series, and it
// wrote the wrong identity into a source row (#614). It is kept for the
// exact-document overlay in #615, which will hand it identities that are
// verified - the same provider, kind and id, or a confirmation a person made -
// and let it decide only which of those spellings belong together.
//
// Resolve is exact first: the same spelling twice is the overwhelming case and
// a map hit answers it. Only a spelling no row has used yet is compared against
// the rest, and only within the rules below. That comparison is a suggestion,
// never an identity: it must not decide what a source row says.
type Clusters struct {
	entries []entry
	exact   map[string]int
}

type entry struct {
	key    string
	words  []string
	digits string
}

// NewClusters builds the clusterer from the series the vault already has. An
// empty list is fine: every resolve then starts a series of its own, which is
// what the first grouping of a channel should do.
func NewClusters(known []Series) *Clusters {
	c := &Clusters{exact: make(map[string]int, len(known))}
	for _, s := range known {
		c.add(s.Key)
	}
	return c
}

// Resolve answers which series a title belongs to: the key of an existing
// series when the title is one of its spellings, otherwise the title's own key,
// which from then on is a series of this clusterer's too.
func (c *Clusters) Resolve(title string) string {
	key := Key(title)
	if key == "" {
		return ""
	}
	if idx, ok := c.exact[key]; ok {
		// The entry's key, not the caller's: a spelling that joined a series on a
		// near match is in this map too, and answering with its own key the second
		// time would split it back out into a series of its own.
		return c.entries[idx].key
	}
	if best, ok := c.nearest(key); ok {
		c.exact[key] = c.exact[best]
		return c.entries[c.exact[best]].key
	}
	c.add(key)
	return key
}

func (c *Clusters) add(key string) {
	if key == "" {
		return
	}
	if _, ok := c.exact[key]; ok {
		return
	}
	c.exact[key] = len(c.entries)
	c.entries = append(c.entries, entry{key: key, words: strings.Fields(key), digits: digitsOf(key)})
}

// nearest finds the closest existing series within the rules. It returns false
// rather than guess: a second series entry is visible and fixable, two shows
// fused under one page is neither.
func (c *Clusters) nearest(key string) (string, bool) {
	words := strings.Fields(key)
	digits := digitsOf(key)
	// A title that is only a generic word ("the", "جودة", "hd") names nothing on
	// its own, and must never absorb a real series by looking like it.
	if len(words) == 1 && generic[words[0]] {
		return "", false
	}
	best := ""
	bestScore := Threshold
	for _, e := range c.entries {
		// Numbers in a series name are part of the name: "Al Hayba 2" is not
		// "Al Hayba", and a remake with a year in the title is not the original.
		if e.digits != digits {
			continue
		}
		if len(e.words) == 1 && generic[e.words[0]] {
			continue
		}
		score := similarity(key, e.key)
		if score > bestScore {
			best, bestScore = e.key, score
		}
	}
	return best, best != ""
}

// generic are the words that say nothing about which show a title names.
var generic = map[string]bool{
	"the": true, "a": true, "an": true, "of": true, "and": true,
	"hd": true, "fhd": true, "uhd": true, "4k": true, "sd": true,
	"hdrip": true, "webrip": true, "web": true, "dl": true, "bluray": true,
	"1080p": true, "720p": true, "2160p": true, "x264": true, "x265": true,
	"مسلسل": true, "جودة": true, "الحلقة": true, "الموسم": true, "في": true, "من": true,
}

// digitsOf keeps the digits of a key, in order, so two titles can be compared
// on the numbers they carry.
func digitsOf(key string) string {
	var b strings.Builder
	for _, r := range key {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
			continue
		}
		if b.Len() > 0 && !strings.HasSuffix(b.String(), " ") {
			b.WriteByte(' ')
		}
	}
	return strings.TrimSpace(b.String())
}

// similarity is one minus the edit distance over the two keys together, so 1 is
// the same string and two unrelated keys of equal length sit near a half. It is
// the measure the person's registry uses - difflib's ratio - in the form that
// keeps the threshold meaning the same thing: a space a channel left out, or one
// it added, is a small distance rather than a different show.
func similarity(a, b string) float64 {
	ra, rb := []rune(a), []rune(b)
	if len(ra) == 0 || len(rb) == 0 {
		return 0
	}
	return 1 - float64(editDistance(ra, rb))/float64(len(ra)+len(rb))
}

func editDistance(a, b []rune) int {
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(b)]
}
