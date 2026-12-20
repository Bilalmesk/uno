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
	req := sendTextRequest(peer, "hi there", 0, 99, false, list)
	if len(req.Entities) != 1 {
		t.Fatalf("request carries %d entities, want one", len(req.Entities))
	}
	bold, ok := req.Entities[0].(*tg.MessageEntityBold)
	if !ok || bold.Offset != 0 || bold.Length != 2 {
		t.Fatalf("request entity = %#v", req.Entities[0])
	}
	plain := sendTextRequest(peer, "hi there", 0, 99, false, nil)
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
