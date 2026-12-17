package tg

import (
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

func testPhoto() *tg.Photo {
	return &tg.Photo{
		ID: 111, AccessHash: 222, FileReference: []byte{1, 2, 3}, DCID: 2,
		Sizes: []tg.PhotoSizeClass{
			&tg.PhotoSize{Type: "m", W: 320, H: 200, Size: 1200},
			&tg.PhotoSizeProgressive{Type: "y", W: 1280, H: 800, Sizes: []int{8000}},
		},
	}
}

func testDocument(mime string, attrs ...tg.DocumentAttributeClass) *tg.MessageMediaDocument {
	return &tg.MessageMediaDocument{Document: &tg.Document{
		ID: 333, AccessHash: 444, FileReference: []byte{4, 5, 6}, DCID: 2,
		MimeType: mime, Size: 4096, Attributes: attrs,
	}}
}

func named(name string) tg.DocumentAttributeClass {
	return &tg.DocumentAttributeFilename{FileName: name}
}

// mediaFromTG decides how one message is drawn: a picture, a video, a voice
// note, or a file card with a name on it. Getting it wrong is the difference
// between a photo in the chat and a download button.
func TestMediaFromTG(t *testing.T) {
	cases := []struct {
		name string
		in   tg.MessageMediaClass
		kind string
		info func(MediaInfo) bool
		why  string
	}{
		{
			name: "a photo",
			in:   &tg.MessageMediaPhoto{Photo: testPhoto()},
			kind: "photo",
			info: func(i MediaInfo) bool { return i.PhotoID == 111 && i.W == 1280 && i.H == 800 },
			why:  "the largest size is the one to show",
		},
		{
			name: "a photo that Telegram emptied",
			in:   &tg.MessageMediaPhoto{Photo: &tg.PhotoEmpty{ID: 111}},
			kind: "photo",
			why:  "nothing to draw and nothing to fetch, but the page says it was a photo rather than nothing",
			info: func(i MediaInfo) bool { return i.Missing },
		},
		{
			name: "an image sent as a file, with a name",
			in:   testDocument("image/jpeg", named("IMG_0001.JPG")),
			kind: "photo",
			info: func(i MediaInfo) bool { return i.Name == "IMG_0001.JPG" && i.DocID == 333 },
			why:  "this is the shape that used to show as a file card",
		},
		{
			name: "an image sent as a file, without a mime",
			in:   testDocument("application/octet-stream", &tg.DocumentAttributeImageSize{W: 800, H: 600}),
			kind: "photo",
			info: func(i MediaInfo) bool { return i.W == 800 && i.H == 600 },
			why:  "ImageSize alone says it is a picture",
		},
		{
			name: "a zip",
			in:   testDocument("application/zip", named("build.zip")),
			kind: "file",
			info: func(i MediaInfo) bool { return i.Name == "build.zip" && i.Mime == "application/zip" },
			why:  "a real file keeps its name and its card",
		},
		{
			name: "a video",
			in: testDocument("video/mp4", named("clip.mp4"),
				&tg.DocumentAttributeVideo{W: 1920, H: 1080, Duration: 12.5}),
			kind: "video",
			info: func(i MediaInfo) bool { return i.W == 1920 && i.H == 1080 && i.Duration == 12 && i.Name == "clip.mp4" },
			why:  "a video with a name is still a video",
		},
		{
			name: "a round video message",
			in:   testDocument("video/mp4", &tg.DocumentAttributeVideo{RoundMessage: true, W: 384, H: 384, Duration: 5}),
			kind: "round",
			why:  "round videos are drawn as a circle, not as a player",
		},
		{
			name: "a voice note",
			in:   testDocument("audio/ogg", &tg.DocumentAttributeAudio{Voice: true, Duration: 7}),
			kind: "voice",
			info: func(i MediaInfo) bool { return i.Duration == 7 },
			why:  "voice notes get the waveform, not the music player",
		},
		{
			name: "a song",
			in:   testDocument("audio/mpeg", &tg.DocumentAttributeAudio{Duration: 200, Title: "Nightcall", Performer: "Kavinsky"}),
			kind: "audio",
			info: func(i MediaInfo) bool { return i.Name == "Nightcall" },
			why:  "a song with no filename is named by its title",
		},
		{
			name: "a sticker",
			in:   testDocument("image/webp", &tg.DocumentAttributeSticker{Alt: "smile"}),
			kind: "sticker",
			why:  "stickers are drawn without a bubble background",
		},
		{
			name: "an animated sticker",
			in:   testDocument("application/x-tgsticker", &tg.DocumentAttributeSticker{Alt: "smile"}, &tg.DocumentAttributeAnimated{}),
			kind: "sticker",
			why:  "an animated sticker is a sticker",
		},
		{
			name: "an animated sticker whose attributes arrive the other way round",
			in:   testDocument("application/x-tgsticker", &tg.DocumentAttributeAnimated{}, &tg.DocumentAttributeSticker{Alt: "smile"}),
			kind: "sticker",
			why:  "the same document must not classify differently because of attribute order",
		},
		{
			name: "an animation",
			in:   testDocument("image/gif", &tg.DocumentAttributeAnimated{}),
			kind: "gif",
			why:  "a looping animation plays by itself",
		},
		{
			name: "a link preview",
			in: &tg.MessageMediaWebPage{Webpage: &tg.WebPage{
				URL: "https://example.com/run", SiteName: "Example", Title: "Run the build",
			}},
			kind: "page",
			info: func(i MediaInfo) bool { return i.Name == "Run the build" && i.Mime == "Example" },
			why:  "the card shows the page's title and site",
		},
		{
			name: "a location",
			in:   &tg.MessageMediaGeo{Geo: &tg.GeoPoint{Lat: 33.5731, Long: -7.5898}},
			kind: "geo",
			why:  "the card can say where the pin points",
			info: func(i MediaInfo) bool { return i.Lat == 33.5731 && i.Long == -7.5898 },
		},
		{
			name: "a location with an empty point",
			in:   &tg.MessageMediaGeo{Geo: &tg.GeoPointEmpty{}},
			kind: "geo",
			why:  "still a location, with no coordinates to claim",
		},
		{
			name: "a venue",
			in: &tg.MessageMediaVenue{Geo: &tg.GeoPoint{Lat: 33.5731, Long: -7.5898},
				Title: "Hassan II Mosque", Address: "Boulevard de la Corniche, Casablanca"},
			kind: "geo",
			why:  "a venue is a location with a name and an address on it",
			info: func(i MediaInfo) bool {
				return i.Name == "Hassan II Mosque" && i.Venue == "Boulevard de la Corniche, Casablanca" && i.Lat == 33.5731
			},
		},
		{
			name: "a live location",
			in:   &tg.MessageMediaGeoLive{Geo: &tg.GeoPoint{Lat: 31.6295, Long: -7.9811}},
			kind: "geo",
			why:  "a moving pin is still a pin",
			info: func(i MediaInfo) bool { return i.Lat == 31.6295 && i.Long == -7.9811 },
		},
		{
			name: "a contact",
			in: &tg.MessageMediaContact{FirstName: "Amina", LastName: "El Fassi",
				PhoneNumber: "+212600000000"},
			kind: "contact",
			why:  "the name and the number are the whole message",
			info: func(i MediaInfo) bool {
				return i.Name == "Amina El Fassi" && i.Phone == "+212600000000"
			},
		},
		{
			name: "a poll",
			in: &tg.MessageMediaPoll{Poll: tg.Poll{
				Question: tg.TextWithEntities{Text: "Lunch tomorrow?"},
				Answers: []tg.PollAnswerClass{
					&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Yes"}, Option: []byte{1}},
					&tg.PollAnswer{Text: tg.TextWithEntities{Text: "No"}, Option: []byte{2}},
				},
			}, Results: tg.PollResults{Results: []tg.PollAnswerVoters{
				{Option: []byte{1}, Voters: 3, Chosen: true},
			}}},
			kind: "poll",
			why:  "question and options travel with the card, with the votes known so far",
			info: func(i MediaInfo) bool {
				return i.Name == "Lunch tomorrow?" && len(i.Options) == 2 &&
					i.Options[0].Text == "Yes" && i.Options[0].Voters == 3 && i.Options[0].Chosen &&
					i.Options[1].Text == "No" && i.Options[1].Voters == 0
			},
		},
		{
			name: "a quiz",
			in: &tg.MessageMediaPoll{Poll: tg.Poll{
				Quiz:     true,
				Question: tg.TextWithEntities{Text: "Capital of Morocco?"},
				Answers: []tg.PollAnswerClass{
					&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Rabat"}, Option: []byte{1}},
					&tg.PollAnswer{Text: tg.TextWithEntities{Text: "Marrakesh"}, Option: []byte{2}},
				},
			}, Results: tg.PollResults{
				TotalVoters: 9,
				Results: []tg.PollAnswerVoters{
					{Option: []byte{1}, Voters: 9, Correct: true},
				},
			}},
			kind: "poll",
			why:  "a quiz says what it is and which answer was the right one",
			info: func(i MediaInfo) bool {
				return i.Quiz && i.TotalVoters == 9 && i.Options[0].Correct
			},
		},
		{
			name: "a dice",
			in:   &tg.MessageMediaDice{Emoticon: "🎲", Value: 4},
			kind: "dice",
			why:  "an animated dice carries the number it landed on",
			info: func(i MediaInfo) bool { return i.Emoticon == "🎲" && i.Value == 4 },
		},
		{
			name: "an unfinished roll",
			in:   &tg.MessageMediaDice{Emoticon: "🎲", Value: 0},
			kind: "dice",
			why:  "pending survives JSON omitting the zero result",
			info: func(i MediaInfo) bool { return i.Emoticon == "🎲" && i.Value == 0 && i.Pending },
		},
		{
			name: "a slot machine",
			in:   &tg.MessageMediaDice{Emoticon: "🎰", Value: 31},
			kind: "dice",
			why:  "the value survives whatever the game was",
			info: func(i MediaInfo) bool { return i.Emoticon == "🎰" && i.Value == 31 },
		},
		{
			name: "a contact",
			in:   &tg.MessageMediaContact{FirstName: "Amina"},
			kind: "contact",
			why:  "a shared contact card",
			info: func(i MediaInfo) bool { return i.Name == "Amina" },
		},
		{
			name: "an emptied document",
			in:   &tg.MessageMediaDocument{Document: &tg.DocumentEmpty{ID: 333}},
			kind: "file",
			why:  "a document Telegram named but did not send: nothing to fetch, but the page still says what it was",
			info: func(i MediaInfo) bool { return i.Missing },
		},
	}

	for _, c := range cases {
		kind, info := mediaFromTG(c.in)
		if kind != c.kind {
			t.Errorf("%s: kind = %q, want %q - %s", c.name, kind, c.kind, c.why)
			continue
		}
		if c.info != nil && !c.info(info) {
			t.Errorf("%s: info = %+v, which does not carry what the interface needs - %s", c.name, info, c.why)
		}
		if kind != "" && info.Kind != kind {
			t.Errorf("%s: info.Kind = %q but the message kind is %q; the downloader reads info.Kind", c.name, info.Kind, kind)
		}
	}
}

// A message the client cannot classify is skipped, not fatal. A panic here
// takes the whole core down while it is caching a chat.
func TestMediaFromTGDoesNotPanicOnEmptyShapes(t *testing.T) {
	cases := map[string]tg.MessageMediaClass{
		"no photo at all":        &tg.MessageMediaPhoto{},
		"a typed nil photo":      &tg.MessageMediaPhoto{Photo: (*tg.Photo)(nil)},
		"no document at all":     &tg.MessageMediaDocument{},
		"a typed nil document":   &tg.MessageMediaDocument{Document: (*tg.Document)(nil)},
		"no webpage at all":      &tg.MessageMediaWebPage{},
		"a typed nil webpage":    &tg.MessageMediaWebPage{Webpage: (*tg.WebPage)(nil)},
		"the empty media marker": &tg.MessageMediaEmpty{},
	}
	for name, media := range cases {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Errorf("%s: mediaFromTG panicked: %v", name, r)
				}
			}()
			if kind, _ := mediaFromTG(media); kind != "" {
				t.Logf("%s: kind = %q (harmless, but nothing was classified)", name, kind)
			}
		}()
	}
}

func TestMediaLocationUsesTelegramObjectAndAdvertisedSize(t *testing.T) {
	fixture := testPhoto()
	kind, photo := mediaFromTG(&tg.MessageMediaPhoto{Photo: fixture})
	if kind != "photo" || photo.PreviewType != "m" || photo.ThumbType != "y" || photo.Size != 8000 {
		t.Fatalf("photo metadata: %s %+v", kind, photo)
	}
	for _, thumb := range []bool{true, false} {
		loc, err := fileLocation(photo, thumb)
		input, ok := loc.(*tg.InputPhotoFileLocation)
		want := "y"
		if thumb {
			want = "m"
		}
		if err != nil || !ok || input.ID != 111 || input.ThumbSize != want {
			t.Fatalf("photo thumb=%v: %+v, %v", thumb, loc, err)
		}
	}
	fixture.Sizes = fixture.Sizes[1:]
	_, photo = mediaFromTG(&tg.MessageMediaPhoto{Photo: fixture})
	loc, err := fileLocation(photo, true)
	if input, ok := loc.(*tg.InputPhotoFileLocation); err != nil || !ok || input.ThumbSize != "y" {
		t.Fatalf("photo with only a large size: %+v, %v", loc, err)
	}

	kind, doc := mediaFromTG(testDocument("image/jpeg", named("IMG_0001.JPG")))
	for _, thumb := range []bool{true, false} {
		loc, err := fileLocation(doc, thumb)
		input, ok := loc.(*tg.InputDocumentFileLocation)
		if kind != "photo" || doc.Name != "IMG_0001.JPG" || err != nil || !ok || input.ID != 333 || input.ThumbSize != "" {
			t.Fatalf("image as file thumb=%v: %s %+v %v", thumb, kind, loc, err)
		}
	}

	raw := testDocument("video/mp4", &tg.DocumentAttributeVideo{})
	raw.Document.(*tg.Document).Thumbs = []tg.PhotoSizeClass{
		&tg.PhotoStrippedSize{Type: "i"},
		&tg.PhotoSizeProgressive{Type: "x", W: 500, H: 400, Sizes: []int{3000}},
	}
	_, video := mediaFromTG(raw)
	loc, err = fileLocation(video, true)
	if input, ok := loc.(*tg.InputDocumentFileLocation); err != nil || !ok || input.ID != 333 || input.ThumbSize != "x" {
		t.Fatalf("document thumbnail: %+v, %v", loc, err)
	}
	_, audio := mediaFromTG(testDocument("audio/mpeg", &tg.DocumentAttributeAudio{Title: "Offline fixture"}))
	if _, err := fileLocation(audio, true); !errors.Is(err, ErrNoMediaThumbnail) {
		t.Fatalf("audio without art: %v", err)
	}

	if kind, info := mediaFromTG(&tg.MessageMediaUnsupported{}); kind != "unsupported" || info.Name == "" {
		t.Fatalf("unsupported attachment: %s %+v", kind, info)
	}
}
