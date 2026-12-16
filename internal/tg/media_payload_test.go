package tg

import (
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

	// A pin with no coordinates is not a location, so it yields nothing rather
	// than a card that promises a place and cannot show one.
	_, empty := mediaFromTG(&tg.MessageMediaGeo{Geo: &tg.GeoPoint{}})
	if empty.Location != nil {
		t.Fatalf("an empty GeoPoint produced a location: %+v", empty.Location)
	}

	_, contact := mediaFromTG(&tg.MessageMediaContact{
		PhoneNumber: "+212600000000", FirstName: "Hamza", LastName: "Amrani", UserID: 55,
	})
	if contact.Contact == nil || contact.Contact.Name != "Hamza Amrani" ||
		contact.Contact.Phone != "+212600000000" || contact.Contact.User != 55 {
		t.Fatalf("contact payload lost: %+v", contact.Contact)
	}

	_, dice := mediaFromTG(&tg.MessageMediaDice{Emoticon: "🎲", Value: 5})
	if dice.Dice == nil || dice.Dice.Value != 5 || dice.Dice.Suit != "🎲" {
		t.Fatalf("dice value lost: %+v", dice.Dice)
	}

	// A named media type Telegram sent without its body must not become a card
	// full of invented detail.
	kind, none := mediaFromTG(&tg.MessageMediaPoll{})
	if kind != "poll" || none.Poll == nil || none.Poll.Question != "" || len(none.Poll.Options) != 0 {
		t.Fatalf("an empty poll produced invented content: %+v", none.Poll)
	}
}
