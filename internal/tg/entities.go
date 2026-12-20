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
		spans = append(spans, entitySpan{off: e.Offset, length: e.Length, class: entityClass(e)})
	}
	// Telegram wants a stable order and does not want two entities crossing
	// each other. Bold over italic is two entities on one range, which is what
	// this produces: they share both edges and nest without overlapping.
	sort.SliceStable(spans, func(i, j int) bool {
		if spans[i].off != spans[j].off {
			return spans[i].off < spans[j].off
		}
		return spans[i].length > spans[j].length
	})
	out := make([]tg.MessageEntityClass, 0, len(spans))
	for _, s := range spans {
		out = append(out, s.class)
	}
	return out, nil
}

type entitySpan struct {
	off    int
	length int
	class  tg.MessageEntityClass
}

func entityClass(e TextEntity) tg.MessageEntityClass {
	switch e.Type {
	case "bold":
		return &tg.MessageEntityBold{Offset: e.Offset, Length: e.Length}
	case "italic":
		return &tg.MessageEntityItalic{Offset: e.Offset, Length: e.Length}
	case "underline":
		return &tg.MessageEntityUnderline{Offset: e.Offset, Length: e.Length}
	case "strike":
		return &tg.MessageEntityStrike{Offset: e.Offset, Length: e.Length}
	case "code":
		return &tg.MessageEntityCode{Offset: e.Offset, Length: e.Length}
	case "pre":
		return &tg.MessageEntityPre{Offset: e.Offset, Length: e.Length}
	case "quote":
		return &tg.MessageEntityBlockquote{Offset: e.Offset, Length: e.Length}
	case "spoiler":
		return &tg.MessageEntitySpoiler{Offset: e.Offset, Length: e.Length}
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
