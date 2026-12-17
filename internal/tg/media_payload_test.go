package tg

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

// Telegram named these media and Uno carried the name while throwing the content
// away. The card then had to say "Uno cannot show this kind of message yet" for
// a poll whose question and options were already sitting in the message.
func TestNamedMediaKeepsItsPayload(t *testing.T) {
	poll := &tg.MessageMediaPoll{
		Poll: tg.Poll{
			ID:       41,
			Question: tg.TextWithEntities{Text: "Which season is best?"},
			Quiz:     true,
			Answers: []tg.PollAnswerClass{
				&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Winter"}, Option: []byte("a")},
				&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Summer"}, Option: []byte("b")},
			},
			HideResultsUntilClose: false,
			SubscribersOnly:       true,
		},
		Results: tg.PollResults{
			Results: []tg.PollAnswerVoters{
				{Option: []byte("b"), Voters: 7, Chosen: true},
				{Option: []byte("a"), Voters: 3, Correct: true},
			},
			TotalVoters: 10,
		},
	}
	kind, info := mediaFromTG(poll)
	if kind != "poll" || info.Poll == nil {
		t.Fatalf("poll payload lost: kind=%q info=%+v", kind, info)
	}
	p := info.Poll
	if p.Question != "Which season is best?" || len(p.Options) != 2 {
		t.Fatalf("question or options wrong: %+v", p)
	}
	// The count travels on an opaque param, so it has to be matched back to the
	// option that carries the same param — not to whichever option comes first.
	if p.Options[0].Text != "Winter" || p.Options[0].Count != 3 || !p.Options[0].Correct {
		t.Fatalf("option 1 mismatched: %+v", p.Options[0])
	}
	if p.Options[1].Text != "Summer" || p.Options[1].Count != 7 || !p.Options[1].Chosen {
		t.Fatalf("option 2 mismatched: %+v", p.Options[1])
	}
	if p.Voters != 10 || !p.Quiz || !p.MembersOnly {
		t.Fatalf("poll flags lost: %+v", p)
	}

	// A poll with no votes yet still shows its full option list.
	_, fresh := mediaFromTG(&tg.MessageMediaPoll{Poll: poll.Poll})
	if fresh.Poll == nil || len(fresh.Poll.Options) != 2 {
		t.Fatalf("fresh poll lost its options: %+v", fresh.Poll)
	}
	for _, option := range fresh.Poll.Options {
		if option.Count != 0 || option.Chosen || option.Correct {
			t.Fatalf("a fresh poll should not invent votes: %+v", option)
		}
	}

	_, live := mediaFromTG(&tg.MessageMediaGeoLive{
		Geo:    &tg.GeoPoint{Lat: 33.5731, Long: -7.5898},
		Period: 3600,
	})
	if live.Location == nil || live.Location.Lat != 33.5731 || live.Location.Long != -7.5898 {
		t.Fatalf("live location lost its coordinates: %+v", live.Location)
	}
	if !live.Location.Live || live.Location.Period != 3600 {
		t.Fatalf("live location lost its liveness: %+v", live.Location)
	}

	_, still := mediaFromTG(&tg.MessageMediaGeo{Geo: &tg.GeoPoint{Lat: 34.022, Long: -6.837}})
	if still.Location == nil || still.Location.Live {
		t.Fatalf("a static pin should not be marked live: %+v", still.Location)
	}

	// Empty is a separate Telegram constructor. A zero in either coordinate
	// is valid and must not disappear during serialization to the UI.
	for _, point := range []tg.GeoPointClass{nil, (*tg.GeoPoint)(nil), &tg.GeoPointEmpty{}, &tg.GeoPoint{Lat: 91}} {
		_, empty := mediaFromTG(&tg.MessageMediaGeo{Geo: point})
		if empty.Location != nil {
			t.Fatalf("invalid point produced a location: %+v", empty.Location)
		}
	}
	m := &Manager{}
	for _, point := range []*tg.GeoPoint{{Long: -4}, {Lat: 22}, {}} {
		row := m.messageForCache("user:7", &tg.Message{ID: 11, Media: &tg.MessageMediaGeo{Geo: point}})
		var wire struct {
			Location map[string]float64 `json:"location"`
		}
		if err := json.Unmarshal([]byte(row.MediaJSON), &wire); err != nil {
			t.Fatal(err)
		}
		lat, hasLat := wire.Location["lat"]
		long, hasLong := wire.Location["long"]
		if !hasLat || !hasLong || lat != point.Lat || long != point.Long {
			t.Fatalf("coordinates lost in cache JSON: %s", row.MediaJSON)
		}
	}

	_, contact := mediaFromTG(&tg.MessageMediaContact{
		PhoneNumber: "+212600000000", FirstName: "Hamza", LastName: "Amrani", UserID: 55,
	})
	if contact.Contact == nil || contact.Contact.Name != "Hamza Amrani" ||
		contact.Contact.Phone != "+212600000000" || contact.Contact.User != 55 {
		t.Fatalf("contact payload lost: %+v", contact.Contact)
	}

	poll.Poll.HideResultsUntilClose = true
	row := m.messageForCache("user:7", &tg.Message{ID: 12, Media: poll})
	for _, key := range []string{`"members_only":true`, `"results_hidden":true`, `"chosen":true`} {
		if !strings.Contains(row.MediaJSON, key) {
			t.Fatalf("missing %s in cache JSON: %s", key, row.MediaJSON)
		}
	}
	for _, key := range []string{`"count":`, `"correct":`, `"voters":`} {
		if strings.Contains(row.MediaJSON, key) {
			t.Fatalf("premature result %s in cache JSON: %s", key, row.MediaJSON)
		}
	}
	poll.Poll.Closed = true
	_, closed := mediaFromTG(poll)
	if closed.Poll == nil || closed.Poll.ResultsHidden || !closed.Poll.Options[0].Correct || closed.Poll.Voters != 10 {
		t.Fatalf("closed poll lost its final results: %+v", closed.Poll)
	}

	// A named media type Telegram sent without its body must not become a card
	// full of invented detail.
	kind, none := mediaFromTG(&tg.MessageMediaPoll{})
	if kind != "poll" || none.Poll == nil || none.Poll.Question != "" || len(none.Poll.Options) != 0 {
		t.Fatalf("an empty poll produced invented content: %+v", none.Poll)
	}
}
