package tg

import (
	"testing"

	"github.com/gotd/td/tg"
)

func TestChannelMemberCountOnlyFromCompletePresentPositive(t *testing.T) {
	m := dialogPageManager(t)
	channel := func(min bool, raw int, present bool) *tg.Channel {
		c := &tg.Channel{ID: 7, AccessHash: 991, Title: "Fixture community", Broadcast: true, Min: min}
		if present {
			c.SetParticipantsCount(raw)
		} else {
			// A nonzero field in an in-memory object is not evidence without
			// its Telegram optional-field flag.
			c.ParticipantsCount = raw
		}
		return c
	}
	cases := []struct {
		name      string
		value     *tg.Channel
		projected int
		stored    int
	}{
		{"complete positive", channel(false, 47, true), 47, 47},
		{"min with positive flag", channel(true, 999, true), 0, 47},
		{"complete unflagged raw value", channel(false, 888, false), 0, 47},
		{"complete omitted", channel(false, 0, false), 0, 47},
		{"complete zero", channel(false, 0, true), 0, 47},
		{"complete negative", channel(false, -5, true), 0, 47},
		{"complete new positive", channel(false, 51, true), 51, 51},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			projected := peerFromChannel(tc.value)
			if projected.Members != tc.projected {
				t.Errorf("projected member count %d, want %d", projected.Members, tc.projected)
			}
			// Exercise the actual entity ingestion path and SQLite upsert, not
			// only a standalone projection of an optional field.
			m.absorbEntities(nil, []tg.ChatClass{tc.value})
			peer, err := m.st.GetPeer("channel:7")
			if err != nil || peer.Members != tc.stored {
				t.Fatalf("stored member count %d, want %d: %v", peer.Members, tc.stored, err)
			}
		})
	}
}
