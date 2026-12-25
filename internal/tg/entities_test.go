package tg

import (
	"context"
	"errors"
	"reflect"
	"sort"
	"testing"
	"unicode/utf16"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// The composer counts in UTF-16 units, so an emoji before a span is two units
// and the core must not recompute the offset from runes. A rune count here
// would put the bold on the wrong characters for every message with an emoji.
func TestTextEntitiesKeepUTF16OffsetsPastAnEmoji(t *testing.T) {
	text := "😀 bold here"
	if units := MessageTextUnits(text); units != 12 {
		t.Fatalf("test text is %d units, not 12", units)
	}
	got, err := TextEntities(text, []TextEntity{{Type: "bold", Offset: 3, Length: 4}})
	if err != nil {
		t.Fatalf("bold after an emoji was refused: %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("entities = %v, want one", got)
	}
	bold, ok := got[0].(*tg.MessageEntityBold)
	if !ok {
		t.Fatalf("entity is %T, want bold", got[0])
	}
	if bold.Offset != 3 || bold.Length != 4 {
		t.Fatalf("bold is %d+%d, want 3+4", bold.Offset, bold.Length)
	}
	// The offset counts UTF-16 units, so the slice has to be taken in those
	// units. Slicing the bytes would cut the emoji in half and give nonsense;
	// counting runes would land one unit short of the word.
	encoded := utf16.Encode([]rune(text))
	if slice := string(utf16.Decode(encoded[bold.Offset : bold.Offset+bold.Length])); slice != "bold" {
		t.Fatalf("the offsets do not name the bold word: %q", slice)
	}
}

// Bold over italic is two entities on one range, not a nested one, and the
// wire order is stable.
func TestTextEntitiesStackOnOneRange(t *testing.T) {
	got, err := TextEntities("hello", []TextEntity{
		{Type: "italic", Offset: 0, Length: 5},
		{Type: "bold", Offset: 0, Length: 5},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("entities = %v, want two", got)
	}
	kinds := []string{}
	for _, e := range got {
		switch e.(type) {
		case *tg.MessageEntityBold:
			kinds = append(kinds, "bold")
		case *tg.MessageEntityItalic:
			kinds = append(kinds, "italic")
		}
	}
	// Both spans are on the same range, and the order follows the input: the
	// sort is stable, so the same two spans in the other order come out the
	// other way round. Neither is nested inside the other.
	if !reflect.DeepEqual(sortedKinds(kinds), []string{"bold", "italic"}) {
		t.Fatalf("entities = %v, want bold and italic", kinds)
	}
	swapped, err := TextEntities("hello", []TextEntity{
		{Type: "bold", Offset: 0, Length: 5},
		{Type: "italic", Offset: 0, Length: 5},
	})
	if err != nil {
		t.Fatal(err)
	}
	swappedKinds := []string{}
	for _, e := range swapped {
		switch e.(type) {
		case *tg.MessageEntityBold:
			swappedKinds = append(swappedKinds, "bold")
		case *tg.MessageEntityItalic:
			swappedKinds = append(swappedKinds, "italic")
		}
	}
	if !reflect.DeepEqual(swappedKinds, []string{"bold", "italic"}) {
		t.Fatalf("order = %v, want the input order bold then italic", swappedKinds)
	}
}

func TestTextEntitiesJoinThreeSpansThatBridgeEachOther(t *testing.T) {
	// The third span overlaps the first, and once they are one range it reaches
	// the second as well. One merge pass leaves two overlapping bold entities,
	// which the reader sees as one run of bold text and the wire carries twice.
	text := "abcdefghijklmnopqrstuvwxyz"
	got, err := TextEntities(text, []TextEntity{
		{Type: "bold", Offset: 0, Length: 10},
		{Type: "bold", Offset: 15, Length: 10},
		{Type: "bold", Offset: 8, Length: 10},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("entities = %d, want one joined range: %v", len(got), got)
	}
	bold, ok := got[0].(*tg.MessageEntityBold)
	if !ok {
		t.Fatalf("entity = %T, want bold", got[0])
	}
	if bold.Offset != 0 || bold.Length != 25 {
		t.Fatalf("entity = offset %d length %d, want offset 0 length 25", bold.Offset, bold.Length)
	}
}

func sortedKinds(kinds []string) []string {
	out := append([]string(nil), kinds...)
	sort.Strings(out)
	return out
}

func TestTextEntitiesRefuseWhatDoesNotFit(t *testing.T) {
	cases := []struct {
		name string
		text string
		list []TextEntity
	}{
		{"past the end", "hello", []TextEntity{{Type: "bold", Offset: 3, Length: 4}}},
		{"negative offset", "hello", []TextEntity{{Type: "bold", Offset: -1, Length: 2}}},
		{"empty range", "hello", []TextEntity{{Type: "bold", Offset: 1, Length: 0}}},
		{"a url the server should detect", "https://example.com", []TextEntity{{Type: "url", Offset: 0, Length: 19}}},
		{"an unknown type", "hello", []TextEntity{{Type: "rainbow", Offset: 0, Length: 5}}},
		{"past the end of an emoji line", "😀 hi", []TextEntity{{Type: "bold", Offset: 4, Length: 2}}},
	}
	for _, c := range cases {
		if _, err := TextEntities(c.text, c.list); !errors.Is(err, ErrEntityInvalid) {
			t.Errorf("%s: err = %v, want ErrEntityInvalid", c.name, err)
		}
	}
}

func TestTextEntitiesDropAnExactDuplicate(t *testing.T) {
	got, err := TextEntities("hello", []TextEntity{
		{Type: "bold", Offset: 0, Length: 5},
		{Type: "bold", Offset: 0, Length: 5},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("entities = %v, want one", got)
	}
}

func TestSendTextRequestCarriesEntities(t *testing.T) {
	peer := &tg.InputPeerUser{UserID: 1, AccessHash: 2}
	list, err := TextEntities("hi there", []TextEntity{{Type: "bold", Offset: 0, Length: 2}})
	if err != nil {
		t.Fatal(err)
	}
	req := sendTextRequest(peer, "hi there", 0, 99, false, list, 0)
	if len(req.Entities) != 1 {
		t.Fatalf("request carries %d entities, want one", len(req.Entities))
	}
	bold, ok := req.Entities[0].(*tg.MessageEntityBold)
	if !ok || bold.Offset != 0 || bold.Length != 2 {
		t.Fatalf("request entity = %#v", req.Entities[0])
	}
	plain := sendTextRequest(peer, "hi there", 0, 99, false, nil, 0)
	if plain.Entities != nil {
		t.Fatalf("a plain message carries entities: %v", plain.Entities)
	}
}

// saveDraft is the request the server sees, so the entity list has to be on it.
func TestSaveDraftCarriesEntities(t *testing.T) {
	m := dialogPageManager(t)
	if err := m.st.UpsertPeer(store.Peer{Key: "user:17", Kind: store.KindUser, ID: 17, AccessHash: 555, Title: "Sample"}); err != nil {
		t.Fatal(err)
	}
	fake := &draftFake{}
	if err := m.saveDraft(context.Background(), fake, "user:17", "hi there", []TextEntity{{Type: "italic", Offset: 0, Length: 2}}); err != nil {
		t.Fatalf("saveDraft: %v", err)
	}
	if len(fake.requests) != 1 {
		t.Fatalf("requests = %d, want 1", len(fake.requests))
	}
	got := fake.requests[0].Entities
	if len(got) != 1 {
		t.Fatalf("draft carries %d entities, want one", len(got))
	}
	if _, ok := got[0].(*tg.MessageEntityItalic); !ok {
		t.Fatalf("draft entity = %T, want italic", got[0])
	}
}

// entitySegment names one entity and its range, so a test can talk about the
// wire form rather than about gotd's types.
func entitySegment(e tg.MessageEntityClass) (kind string, off, length int, ok bool) {
	switch v := e.(type) {
	case *tg.MessageEntityBold:
		return "bold", v.Offset, v.Length, true
	case *tg.MessageEntityItalic:
		return "italic", v.Offset, v.Length, true
	case *tg.MessageEntityUnderline:
		return "underline", v.Offset, v.Length, true
	case *tg.MessageEntityStrike:
		return "strike", v.Offset, v.Length, true
	case *tg.MessageEntityCode:
		return "code", v.Offset, v.Length, true
	case *tg.MessageEntityPre:
		return "pre", v.Offset, v.Length, true
	case *tg.MessageEntityBlockquote:
		return "quote", v.Offset, v.Length, true
	case *tg.MessageEntitySpoiler:
		return "spoiler", v.Offset, v.Length, true
	}
	return "", 0, 0, false
}

// Two styles over partially overlapping selections cannot both go on the wire
// as they stand: an entity is one range, and no pair of ranges can cover a
// crossing pair. The composer mirror draws that case per segment (#393), so
// the core has to send the same segments, or what is drawn and what is sent
// disagree. Dot's case: an emoji, bold over "abc" and italic over "cde". The
// emoji is two UTF-16 units, so the letters start at unit 2, not 1.
func TestTextEntitiesSplitACrossingPairIntoSegments(t *testing.T) {
	text := "🙂abcde"
	units := MessageTextUnits(text)
	if units != 7 {
		t.Fatalf("test text is %d units, not 7", units)
	}
	got, err := TextEntities(text, []TextEntity{
		{Type: "bold", Offset: 2, Length: 3},   // "abc"
		{Type: "italic", Offset: 4, Length: 3}, // "cde"
	})
	if err != nil {
		t.Fatalf("crossing styles were refused: %v", err)
	}
	type seg struct {
		kind   string
		off    int
		length int
	}
	segs := make([]seg, 0, len(got))
	for _, e := range got {
		kind, off, length, ok := entitySegment(e)
		if !ok {
			t.Fatalf("entity %T is not one of the composer's styles", e)
		}
		segs = append(segs, seg{kind, off, length})
	}
	// "ab" bold, "c" both, "de" italic. The crossing pair becomes four
	// entities because bold has to stop where italic starts and resume: any
	// fewer and one of them crosses the other again.
	want := []seg{{"bold", 2, 2}, {"bold", 4, 1}, {"italic", 4, 1}, {"italic", 5, 2}}
	if len(segs) != len(want) {
		t.Fatalf("entities = %v, want %v", segs, want)
	}
	for i := range want {
		if segs[i] != want[i] {
			t.Fatalf("entities = %v, want %v", segs, want)
		}
	}
	// The property itself, stated as a property: no two entities cross. The
	// per-unit reading below cannot catch a crossing pair - bold 2..5 with
	// italic 4..7 reads character for character exactly like the split form -
	// so the crossing has to be asserted on its own.
	for i := range segs {
		for j := range segs {
			a, b := segs[i], segs[j]
			if a.off < b.off && b.off < a.off+a.length && a.off+a.length < b.off+b.length {
				t.Fatalf("%s %d+%d crosses %s %d+%d", a.kind, a.off, a.length, b.kind, b.off, b.length)
			}
		}
	}
	// What a reader sees, unit by unit: the text is unchanged and every unit
	// carries exactly the styles that were asked for.
	style := make([]string, units)
	for _, s := range segs {
		if s.off < 0 || s.off+s.length > units {
			t.Fatalf("%s %d+%d runs past the text", s.kind, s.off, s.length)
		}
		for i := s.off; i < s.off+s.length; i++ {
			if style[i] == "" {
				style[i] = s.kind
			} else {
				style[i] += "+" + s.kind
			}
		}
	}
	wantStyle := []string{"", "", "bold", "bold", "bold+italic", "italic", "italic"}
	for i := range wantStyle {
		if style[i] != wantStyle[i] {
			t.Fatalf("unit %d is %q, want %q", i, style[i], wantStyle[i])
		}
	}
}

// The same style twice over ranges that overlap is one range: splitting it
// first would put two identical bold entities on the same characters.
func TestTextEntitiesMergeSameStyleOverlappingRanges(t *testing.T) {
	got, err := TextEntities("abcdefghijklmno", []TextEntity{
		{Type: "bold", Offset: 0, Length: 10},
		{Type: "bold", Offset: 5, Length: 10},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("entities = %v, want one", got)
	}
	kind, off, length, ok := entitySegment(got[0])
	if !ok || kind != "bold" || off != 0 || length != 15 {
		t.Fatalf("entity = %s %d+%d, want bold 0+15", kind, off, length)
	}
}
