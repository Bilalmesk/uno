package tg

import (
	"encoding/json"
	"testing"

	"github.com/gotd/td/tg"
)

// Telegram named these media and Uno carried the name while throwing the content
// away. The card then had to say "Uno cannot show this kind of message yet" for
// the cards whose payload was already sitting in the message.
func TestNamedMediaKeepsItsPayload(t *testing.T) {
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

	// A named media type Telegram sent without its body must not become a card
	// full of invented detail.
}

func TestVenueCachePreservesNameAndAddressWithoutInventingAPoint(t *testing.T) {
	for _, tc := range []struct {
		name      string
		point     tg.GeoPointClass
		wantPoint bool
	}{
		{"zero is a real point", &tg.GeoPoint{}, true},
		{"empty is not a point", &tg.GeoPointEmpty{}, false},
		{"invalid is not a point", &tg.GeoPoint{Lat: 91}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row := (&Manager{}).messageForCache("user:7", &tg.Message{ID: 12, Media: &tg.MessageMediaVenue{
				Geo: tc.point, Title: "  Atlas Library ", Address: " 8 Cedar Walk ",
				Provider: "not a link", VenueID: "provider metadata is not needed",
			}})
			var wire struct {
				Location map[string]float64               `json:"location"`
				Venue    *struct{ Title, Address string } `json:"venue"`
			}
			if row.MediaKind != "geo" || json.Unmarshal([]byte(row.MediaJSON), &wire) != nil {
				t.Fatalf("venue payload not cached as geo: %q %q", row.MediaKind, row.MediaJSON)
			}
			if wire.Venue == nil || wire.Venue.Title != "Atlas Library" || wire.Venue.Address != "8 Cedar Walk" {
				t.Fatalf("cache lost the venue's presentation facts: %+v", wire.Venue)
			}
			if !tc.wantPoint {
				if wire.Location != nil {
					t.Fatalf("cache invented a point: %+v", wire.Location)
				}
				return
			}
			lat, hasLat := wire.Location["lat"]
			long, hasLong := wire.Location["long"]
			if !hasLat || !hasLong || lat != 0 || long != 0 {
				t.Fatalf("cache dropped an actual zero coordinate: %+v", wire.Location)
			}
		})
	}
}
