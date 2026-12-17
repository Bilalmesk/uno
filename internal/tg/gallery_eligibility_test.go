package tg

import (
	"encoding/json"
	"testing"

	"github.com/gotd/td/tg"
)

func TestStillGalleryMessageEligibility(t *testing.T) {
	for _, test := range []struct {
		name      string
		media     tg.MessageMediaClass
		noForward bool
		delay     int
		blocked   bool
	}{
		{"photo", &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1}}, false, 0, false},
		{"spoiler", &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1}, Spoiler: true}, false, 0, true},
		{"one-time", &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1}, TTLSeconds: 5}, false, 0, true},
		{"message timer", &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1}}, false, 20, true},
		{"forwarding restricted", &tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 1}}, true, 0, true},
		{"still sticker", &tg.MessageMediaDocument{Document: &tg.Document{ID: 2, MimeType: "image/webp", Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeSticker{}}}}, false, 0, false},
		{"spoiler document", &tg.MessageMediaDocument{Spoiler: true, Document: &tg.Document{ID: 3, MimeType: "image/png"}}, false, 0, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			m := &Manager{}
			row := m.messageForCache("user:1", &tg.Message{ID: 40, Media: test.media, Noforwards: test.noForward, TTLPeriod: test.delay})
			var info MediaInfo
			if err := json.Unmarshal([]byte(row.MediaJSON), &info); err != nil || info.GalleryBlocked == nil || *info.GalleryBlocked != test.blocked {
				t.Fatalf("want gallery blocked=%t, got %s (%v)", test.blocked, row.MediaJSON, err)
			}
		})
	}
	var legacy MediaInfo
	if err := json.Unmarshal([]byte(`{"kind":"photo","photo_id":1}`), &legacy); err != nil || legacy.GalleryBlocked != nil {
		t.Fatalf("legacy row must not opt into browsing: %+v (%v)", legacy, err)
	}
}
