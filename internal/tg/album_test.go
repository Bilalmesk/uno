package tg

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

// An album is several messages carrying the same grouped id. The id sits on the
// message, not inside its media, so the ingest path has to copy it across:
// without it, an album of three photos is indistinguishable from three photos
// posted one after another.
func TestAlbumIdentitySurvivesIngest(t *testing.T) {
	m := &Manager{}
	albumPhoto := &tg.Message{
		ID:        41,
		PeerID:    &tg.PeerUser{UserID: 7},
		Date:      1700000000,
		GroupedID: 777,
		Media: &tg.MessageMediaPhoto{
			Photo: &tg.Photo{ID: 901, DCID: 2},
		},
	}
	cached := m.messageForCache("user:7", albumPhoto)
	if cached.MediaKind != "photo" {
		t.Fatalf("photo classified as %q", cached.MediaKind)
	}
	if !strings.Contains(cached.MediaJSON, `"grouped_id":777`) {
		t.Fatalf("album id lost from the cached row: %s", cached.MediaJSON)
	}

	// A message posted on its own must not pick up an album it is not part of.
	alone := &tg.Message{
		ID:     42,
		PeerID: &tg.PeerUser{UserID: 7},
		Date:   1700000010,
		Media: &tg.MessageMediaPhoto{
			Photo: &tg.Photo{ID: 902, DCID: 2},
		},
	}
	if got := m.messageForCache("user:7", alone); strings.Contains(got.MediaJSON, "grouped_id") {
		t.Fatalf("a message with no album invented one: %s", got.MediaJSON)
	}

	// The id has to survive serialisation, because the interface groups an album
	// by comparing the ids on neighbouring rows.
	text, err := json.Marshal(MediaInfo{Kind: "photo", DocID: 1, GroupedID: 888})
	if err != nil || !strings.Contains(string(text), `"grouped_id":888`) {
		t.Fatalf("grouped id did not serialise: %q err %v", string(text), err)
	}
	// A zero id is omitted rather than written as a value the interface would
	// then have to interpret as "an album with no other members".
	empty, err := json.Marshal(MediaInfo{Kind: "photo", DocID: 1})
	if err != nil || strings.Contains(string(empty), "grouped_id") {
		t.Fatalf("a zero grouped id was serialised: %q err %v", string(empty), err)
	}
}
