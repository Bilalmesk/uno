package tg

import (
	"encoding/json"
	"testing"

	"github.com/gotd/td/tg"
)

func TestMediaGalleryMetadata(t *testing.T) {
	m := &Manager{}
	for _, media := range []tg.MessageMediaClass{
		&tg.MessageMediaPhoto{Photo: &tg.Photo{ID: 123}, Spoiler: true},
		&tg.MessageMediaDocument{Document: &tg.Document{ID: 456, MimeType: "video/mp4", Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeVideo{W: 1280, H: 720}}}, Spoiler: true},
	} {
		plain := m.messageForCache("user:1", &tg.Message{ID: 2, Media: media})
		var plainInfo MediaInfo
		if err := json.Unmarshal([]byte(plain.MediaJSON), &plainInfo); err != nil || plainInfo.GroupedID != "" || plainInfo.Noforwards || plainInfo.Ephemeral {
			t.Fatalf("%T: unknown album must stay absent: %s (%v)", media, plain.MediaJSON, err)
		}
		got := m.messageForCache("user:1", &tg.Message{ID: 1, GroupedID: 9007199254740993, TTLPeriod: 10, Noforwards: true, Media: media})
		var info MediaInfo
		if err := json.Unmarshal([]byte(got.MediaJSON), &info); err != nil || !info.Ephemeral || !info.Noforwards || !info.Spoiler || info.GroupedID != "9007199254740993" {
			t.Fatalf("%T: album or restrictions lost: %s (%v)", media, got.MediaJSON, err)
		}
	}
}
