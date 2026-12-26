package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

type shotFixture struct {
	videoSaveRPC
	t      *testing.T
	remote *tg.Message
	chat   *tg.Channel
	after  func()
}

func (f *shotFixture) ChannelsGetMessages(_ context.Context, req *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error) {
	channel, ok := req.Channel.(*tg.InputChannel)
	if !ok || channel.ChannelID != 5 || channel.AccessHash != 888 || len(req.ID) != 1 ||
		req.ID[0].(*tg.InputMessageID).ID != 12 {
		f.t.Fatal("wrong proof peer or message")
	}
	if f.after != nil {
		f.after()
	}
	if f.remote == nil {
		return &tg.MessagesChannelMessages{Chats: []tg.ChatClass{f.chat}}, nil
	}
	return &tg.MessagesChannelMessages{Messages: []tg.MessageClass{f.remote}, Chats: []tg.ChatClass{f.chat}}, nil
}

func TestShotExactProofRefusesStaleOrProtectedSources(t *testing.T) {
	for _, name := range []string{
		"allowed", "spoiler-redactable", "unknown-entity", "malformed-spoiler", "same-id-wrong-peer", "nil-peer", "nil-sender",
		"protected-message", "protected-chat", "timed", "missing", "new-edit", "edited-text", "changed-spans",
		"hidden-cache", "deleted-cache", "retired", "cache-retired", "file", "replaced-file", "media-spoiler",
		"file-proof-changes", "photo", "replaced-photo", "photo-spoiler",
	} {
		t.Run(name, func(t *testing.T) {
			const peer = "channel:5"
			const id = 12
			rev := ShotRevision{TranslateRevision: TranslateRevision{Text: "visible secret", EditTS: 1}, TS: 2}
			row := store.Message{PeerKey: peer, MsgID: id, Text: rev.Text, EditTS: rev.EditTS, TS: rev.TS}
			f := &shotFixture{
				t: t, remote: &tg.Message{ID: id, PeerID: &tg.PeerChannel{ChannelID: 5}, Message: rev.Text, EditDate: 1, Date: 2},
				chat: &tg.Channel{ID: 5},
			}
			active := true
			switch name {
			case "spoiler-redactable", "malformed-spoiler", "changed-spans":
				rev.Entities = `[{"t":"spoiler","o":8,"l":6}]`
				if name == "malformed-spoiler" {
					rev.Entities = `[{"t":"spoiler","o":8,"l":999}]`
				}
				row.Entities = rev.Entities
				f.remote.Entities = []tg.MessageEntityClass{&tg.MessageEntitySpoiler{Offset: 8, Length: 6}}
				if name == "changed-spans" {
					f.remote.Entities[0] = &tg.MessageEntityBold{Offset: 8, Length: 6}
				}
			case "unknown-entity":
				f.remote.Entities = []tg.MessageEntityClass{&tg.MessageEntityURL{Offset: 0, Length: 7}}
			case "same-id-wrong-peer":
				f.remote.PeerID = &tg.PeerChannel{ChannelID: 6}
			case "nil-peer":
				f.remote.PeerID = (*tg.PeerChannel)(nil)
			case "nil-sender":
				f.remote.FromID = (*tg.PeerUser)(nil)
			case "protected-message":
				f.remote.Noforwards = true
			case "protected-chat":
				f.chat.Noforwards = true
			case "timed":
				f.remote.TTLPeriod = 30
			case "missing":
				f.remote = nil
			case "new-edit":
				f.remote.EditDate++
			case "edited-text":
				f.remote.Message = "changed"
			case "hidden-cache":
				row.Hidden = true
			case "deleted-cache":
				row.Deleted = true
			case "retired":
				f.after = func() { active = false }
			case "cache-retired":
				f.after = func() { row.Hidden = true }
			case "photo", "replaced-photo", "photo-spoiler":
				rev.MediaKind, row.MediaKind = "photo", "photo"
				row.MediaJSON = `{"kind":"photo","photo_id":9007199254740993}`
				row.StampPhotoRevision()
				rev.PhotoRevision = row.PhotoRevision
				photo := &tg.Photo{ID: 9007199254740993}
				f.remote.Media = &tg.MessageMediaPhoto{Photo: photo, Spoiler: name == "photo-spoiler"}
				if name == "replaced-photo" {
					photo.ID--
				}
			case "file", "replaced-file", "media-spoiler", "file-proof-changes":
				rev.MediaKind, row.MediaKind = "file", "file"
				row.MediaJSON = `{"kind":"file","doc_id":9007199254740993}`
				doc := &tg.Document{ID: 9007199254740993, MimeType: "application/pdf"}
				f.remote.Media = &tg.MessageMediaDocument{Document: doc, Spoiler: name == "media-spoiler"}
				if name == "replaced-file" {
					doc.ID--
				}
			}
			verify := func() (string, error) {
				return verifyShotSources(t.Context(), f, &tg.InputPeerChannel{ChannelID: 5, AccessHash: 888},
					peer, 90, []int{id}, map[int]ShotRevision{id: rev},
					func() bool { return active }, func(checkID int, s ShotRevision) (translationMediaIdentity, bool) {
						return cachedShotSource(row, peer, checkID, s)
					})
			}
			proof, err := verify()
			if name == "allowed" || name == "spoiler-redactable" || name == "file" || name == "file-proof-changes" || name == "photo" {
				if err != nil || len(proof) != 64 {
					t.Fatalf("allowed proof=%q err=%v", proof, err)
				}
				if name == "file-proof-changes" {
					// The same caption and edit timestamp with adjacent int64
					// file IDs must not reuse the preview's proof at export.
					row.MediaJSON = `{"kind":"file","doc_id":9007199254740992}`
					f.remote.Media.(*tg.MessageMediaDocument).Document.(*tg.Document).ID--
					next, err := verify()
					if err != nil || next == "" || next == proof {
						t.Fatalf("replacement proof=%q err=%v", next, err)
					}
				}
			} else if !errors.Is(err, ErrShotSource) || proof != "" {
				t.Fatalf("refused proof=%q err=%v", proof, err)
			}
		})
	}
}

func TestShotRevisionsRejectInvalidSelectionAndSpoilerBoundary(t *testing.T) {
	rev := ShotRevision{TranslateRevision: TranslateRevision{Text: "a😀b", Entities: `[{"t":"spoiler","o":1,"l":2}]`}, TS: 1}
	if err := ValidateShotRevisions([]int{1}, map[int]ShotRevision{1: rev}); err != nil {
		t.Fatal(err)
	}
	for _, raw := range []string{
		`[{"t":"spoiler","o":2,"l":1}]`, `[{"t":"spoiler","o":1,"l":99}]`,
		`[{"t":"spoiler","o":1,"l":2,"unknown":true}]`, `[null]`,
		`[{"t":"blockquote","o":0,"l":1,"collapsed":true}]`,
	} {
		rev.Entities = raw
		if ValidateShotRevisions([]int{1}, map[int]ShotRevision{1: rev}) == nil {
			t.Fatal("accepted malformed or concealed entity")
		}
	}
	rev.Entities = ""
	if ValidateShotRevisions([]int{1, 1}, map[int]ShotRevision{1: rev, 2: rev}) == nil {
		t.Fatal("accepted repeated ids")
	}
}
