package tg

import (
	"database/sql"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

func TestUnattributedDeleteMissingAndAmbiguousAreDifferent(t *testing.T) {
	m, st := keepManager(t)
	if err := m.SetKeep(t.Context(), KeepSettings{KeepDeleted: true}); err != nil {
		t.Fatal(err)
	}
	// 41 is ambiguous among common peers; 42 is absent from the common cache
	// (but a same-numbered channel row is unrelated); 43 is an ordinary
	// unambiguous deletion; 44 must not be retained under the keep switch.
	for _, row := range []store.Message{
		{PeerKey: "user:8", MsgID: 41, Text: "synthetic a"},
		{PeerKey: "chat:9", MsgID: 41, Text: "synthetic b"},
		{PeerKey: "channel:10", MsgID: 42, Text: "synthetic unrelated"},
		{PeerKey: "user:8", MsgID: 43, Text: "synthetic ordinary"},
		{PeerKey: "user:8", MsgID: 44, Text: "synthetic timed", AutoDelete: true},
	} {
		if err := st.UpsertMessage(row); err != nil {
			t.Fatal(err)
		}
	}
	events, cancel := m.hub.Subscribe()
	defer cancel()
	if err := m.onAnyDeleteMessages(t.Context(), tg.Entities{}, 0, []int{41, 42, 43, 44}); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"user:8", "chat:9"} {
		if row, err := st.GetMessage(key, 41); err != nil || row.Deleted {
			t.Fatalf("ambiguous row changed in %s: %v", key, err)
		}
	}
	if row, err := st.GetMessage("channel:10", 42); err != nil || row.Deleted || row.Text != "synthetic unrelated" {
		t.Fatalf("same-ID unrelated channel changed: %v", err)
	}
	if row, err := st.GetMessage("user:8", 43); err != nil || !row.Deleted {
		t.Fatalf("ordinary exact deletion not kept/marked: %v", err)
	}
	if _, err := st.GetMessage("user:8", 44); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("timed exact deletion not removed: %v", err)
	}
	got := map[int]map[string]any{}
	for {
		select {
		case ev := <-events:
			if ev.Type != "delete" {
				continue
			}
			data, ok := ev.Data.(map[string]any)
			if !ok {
				t.Fatal("unexpected event payload")
			}
			for _, id := range data["ids"].([]int) {
				got[id] = data
			}
		default:
			goto done
		}
	}
done:
	if got[43]["peer_key"] != "user:8" || got[43]["kept"] != true || got[44]["peer_key"] != "user:8" || got[44]["kept"] == true {
		t.Fatalf("known ordinary/timed controls did not publish exact outcomes: %+v", got)
	}
	if _, ok := got[41]; ok {
		t.Errorf("AMBIGUOUS_GUESS published for unresolved multi-peer ID")
	}
	if got[42]["peer_key"] != "" || got[42]["kept"] == true {
		// No eligible local cached row is being preserved at 42. The view
		// can still have it from an earlier history response, so it needs
		// the common-sequence removal, not an invented kept marker.
		t.Errorf("MISSING_CACHE_REMOVAL absent; zero-match must not be conflated with ambiguity")
	}
	t.Logf("DELETE_BOUNDARY ordinary=%v timed=%v ambiguous=%v missing=%v", got[43] != nil, got[44] != nil, got[41] != nil, got[42] != nil)
}
