package tg

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sort"

	"github.com/gotd/td/tg"
)

// ErrEntityInvalid means the composer's formatting could not be put on the
// wire: an unknown type, a span outside the text, or a range the page and the
// core disagree about. It is refused rather than dropped, because a message
// that quietly loses its bold is worse than one that says why it was not sent.
var ErrEntityInvalid = errors.New("that formatting does not fit this message")

// TextEntity is one styled range as the composer sends it. Offsets and lengths
// are UTF-16 code units, the same unit the page's strings use and the same one
// Telegram's entities are measured in, so nothing here converts them from
// runes. An emoji therefore counts as two units on both sides of the wire.
type TextEntity struct {
	Type   string `json:"t"`
	Offset int    `json:"o"`
	Length int    `json:"l"`
}

// composerEntityTypes are the styles a person can apply from the composer.
// URLs, emails, mentions and formatted dates are deliberately absent: Telegram
// detects a plain URL itself, and a hand-made one that disagrees with the text
// is a broken link on the other side.
var composerEntityTypes = map[string]bool{
	"bold": true, "italic": true, "underline": true, "strike": true,
	"code": true, "pre": true, "quote": true, "spoiler": true,
}

// TextEntities turns the composer's list into Telegram entities, refusing
// anything that does not fit the text it is attached to.
func TextEntities(text string, list []TextEntity) ([]tg.MessageEntityClass, error) {
	if len(list) == 0 {
		return nil, nil
	}
	units := MessageTextUnits(text)
	spans := make([]entitySpan, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, e := range list {
		if !composerEntityTypes[e.Type] || e.Offset < 0 || e.Length <= 0 || e.Offset+e.Length > units {
			return nil, ErrEntityInvalid
		}
		key := fmt.Sprintf("%s|%d|%d", e.Type, e.Offset, e.Length)
		if seen[key] {
			continue
		}
		seen[key] = true
		spans = append(spans, entitySpan{typ: e.Type, off: e.Offset, length: e.Length})
	}
	wire := wireSpans(spans)
	out := make([]tg.MessageEntityClass, 0, len(wire))
	for _, s := range wire {
		out = append(out, entityClass(s.typ, s.off, s.length))
	}
	return out, nil
}

// entitySpan is one styled range on its way to the wire. It keeps the style's
// name rather than a built entity, because a range that gets split has to be
// rebuilt at its new offsets: carrying the original entity through a split is
// how four segments once arrived as the two ranges they were cut from.
type entitySpan struct {
	typ    string
	off    int
	length int
}

func (s entitySpan) end() int { return s.off + s.length }

// wireSpans is the shape Telegram accepts: a stable order and no two spans
// crossing. Bold over italic on one range is two entities on that range, which
// nests without crossing. Two styles over partially overlapping selections have
// no such pair - an entity is one range, and two ranges that cross cannot both
// be sent as they stand - so they are cut into segments, one per run of text
// covered by the same set of styles. The composer mirror draws the same
// segments (#393), so what is drawn in the composer and what is sent agree.
func wireSpans(spans []entitySpan) []entitySpan {
	joined := joinSameType(spans)
	if !crosses(joined) {
		return sortSpans(joined)
	}
	out := sortSpans(splitAtBoundaries(joined))
	// The split that one crossing forced also cut apart spans that were
	// crossing nothing. Put those pieces back where the joined range still
	// crosses nothing, so a nested pair stays the single range it was.
	for changed := true; changed; {
		changed = false
		for i := 0; i < len(out) && !changed; i++ {
			for j := 0; j < len(out); j++ {
				if i == j || out[i].typ != out[j].typ || out[i].end() != out[j].off {
					continue
				}
				merged := entitySpan{
					typ:    out[i].typ,
					off:    out[i].off,
					length: out[j].end() - out[i].off,
				}
				rest := make([]entitySpan, 0, len(out)-1)
				for k := range out {
					if k != i && k != j {
						rest = append(rest, out[k])
					}
				}
				rest = append(rest, merged)
				// It has to cross nothing in the result, and it has to still fit
				// inside what was asked for: a join that crosses one of the
				// requested ranges would undo the split it just survived.
				if crosses(rest) || crosses(append(append([]entitySpan(nil), joined...), merged)) {
					continue
				}
				out = sortSpans(rest)
				changed = true
				break
			}
		}
	}
	return out
}

// joinSameType turns one style over two overlapping ranges into one range. The
// reader cannot tell the difference, and without it the split below would put
// two identical entities on the same characters.
func joinSameType(spans []entitySpan) []entitySpan {
	out := make([]entitySpan, 0, len(spans))
	for _, s := range spans {
		merged := false
		for i := range out {
			if out[i].typ != s.typ || s.off > out[i].end() || out[i].off > s.end() {
				continue
			}
			from, to := out[i].off, out[i].end()
			if s.off < from {
				from = s.off
			}
			if s.end() > to {
				to = s.end()
			}
			out[i].off = from
			out[i].length = to - from
			merged = true
			break
		}
		if !merged {
			out = append(out, s)
		}
	}
	// One pass is not a fixed point: merging s into out[i] can make out[i] reach
	// an entry that was accepted before it, and that pair is never looked at
	// again. Three spans that bridge each other - [0,10], [15,25], [8,18] - came
	// out as [0,18] and [15,25], two overlapping entities on the wire that the
	// reader sees as one. Repeat until nothing moves, the same way the merge-back
	// above does, so the file has one idiom for "keep going until it settles".
	for changed := true; changed; {
		changed = false
		for i := 0; i < len(out) && !changed; i++ {
			for j := i + 1; j < len(out); j++ {
				if out[i].typ != out[j].typ || out[i].off > out[j].end() || out[j].off > out[i].end() {
					continue
				}
				from, to := out[i].off, out[i].end()
				if out[j].off < from {
					from = out[j].off
				}
				if out[j].end() > to {
					to = out[j].end()
				}
				out[i].off = from
				out[i].length = to - from
				out = append(out[:j], out[j+1:]...)
				changed = true
				break
			}
		}
	}
	return out
}

// splitAtBoundaries cuts every span at every edge any span has, so each piece
// is covered by the same set of styles throughout and no two pieces can cross.
func splitAtBoundaries(spans []entitySpan) []entitySpan {
	edges := make([]int, 0, len(spans)*2)
	for _, s := range spans {
		edges = append(edges, s.off, s.end())
	}
	sort.Ints(edges)
	unique := edges[:0]
	for i, e := range edges {
		if i == 0 || e != unique[len(unique)-1] {
			unique = append(unique, e)
		}
	}
	out := make([]entitySpan, 0, len(spans)*2)
	for i := 0; i+1 < len(unique); i++ {
		from, to := unique[i], unique[i+1]
		if to <= from {
			continue
		}
		for _, s := range spans {
			if s.off <= from && s.end() >= to {
				out = append(out, entitySpan{typ: s.typ, off: from, length: to - from})
			}
		}
	}
	return out
}

// crosses reports whether two spans of different styles overlap without one
// containing the other. Two spans of one style are not a crossing: the same
// style twice is one range, and joinSameType has already said so.
func crosses(spans []entitySpan) bool {
	for i := range spans {
		for j := range spans {
			a, b := spans[i], spans[j]
			if a.typ == b.typ {
				continue
			}
			if a.off < b.off && b.off < a.end() && a.end() < b.end() {
				return true
			}
		}
	}
	return false
}

func sortSpans(spans []entitySpan) []entitySpan {
	out := append([]entitySpan(nil), spans...)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].off != out[j].off {
			return out[i].off < out[j].off
		}
		return out[i].length > out[j].length
	})
	return out
}

func entityClass(typ string, off, length int) tg.MessageEntityClass {
	switch typ {
	case "bold":
		return &tg.MessageEntityBold{Offset: off, Length: length}
	case "italic":
		return &tg.MessageEntityItalic{Offset: off, Length: length}
	case "underline":
		return &tg.MessageEntityUnderline{Offset: off, Length: length}
	case "strike":
		return &tg.MessageEntityStrike{Offset: off, Length: length}
	case "code":
		return &tg.MessageEntityCode{Offset: off, Length: length}
	case "pre":
		return &tg.MessageEntityPre{Offset: off, Length: length}
	case "quote":
		return &tg.MessageEntityBlockquote{Offset: off, Length: length}
	case "spoiler":
		return &tg.MessageEntitySpoiler{Offset: off, Length: length}
	}
	return nil
}

// DecodeTextEntities reads the composer's JSON list. Unknown fields are
// refused so a page that starts sending a new key cannot have it silently
// ignored here while it is honoured there.
func DecodeTextEntities(raw []byte) ([]TextEntity, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var list []TextEntity
	if err := decoder.Decode(&list); err != nil {
		return nil, ErrEntityInvalid
	}
	if decoder.Decode(new(any)) == nil {
		return nil, ErrEntityInvalid
	}
	return list, nil
}
