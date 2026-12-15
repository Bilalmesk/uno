package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

type videoSaveFixture struct {
	t                 *testing.T
	data              *tg.MessagesChannelMessages
	chat              *tg.Channel
	channel, fallback int
}

func (f *videoSaveFixture) ChannelsGetMessages(_ context.Context, req *tg.ChannelsGetMessagesRequest) (tg.MessagesMessagesClass, error) {
	f.channel++
	c := req.Channel.(*tg.InputChannel)
	if c.ChannelID != 5 || c.AccessHash != 888 || len(req.ID) != 1 || req.ID[0].(*tg.InputMessageID).ID != 12 {
		f.t.Fatal("wrong channel or message")
	}
	return f.data, nil
}

func (f *videoSaveFixture) MessagesGetMessages(context.Context, []tg.InputMessageClass) (tg.MessagesMessagesClass, error) {
	f.t.Fatal("channel requested on wrong message namespace")
	return nil, nil
}
func (f *videoSaveFixture) ChannelsGetChannels(context.Context, []tg.InputChannelClass) (tg.MessagesChatsClass, error) {
	f.fallback++
	if f.chat == nil {
		return &tg.MessagesChats{}, nil
	}
	return &tg.MessagesChats{Chats: []tg.ChatClass{f.chat}}, nil
}
func (f *videoSaveFixture) MessagesGetChats(context.Context, []int64) (tg.MessagesChatsClass, error) {
	f.t.Fatal("verified on wrong chat namespace")
	return nil, nil
}

func TestSaveOnlyTheExactUnprotectedVideo(t *testing.T) {
	for _, variant := range []string{"valid", "missing-chat", "fallback-full", "fallback-protected", "protected-chat", "minimum", "wrong-peer", "wrong-id", "changed-media", "protected-message", "expiring-message", "ephemeral-media", "round"} {
		t.Run(variant, func(t *testing.T) {
			ch := &tg.Channel{ID: 5, AccessHash: 888}
			doc := &tg.Document{ID: 456, AccessHash: 999, FileReference: []byte{1}, DCID: 2, Size: 100, MimeType: "video/mp4",
				Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeVideo{Duration: 30, W: 720, H: 480}},
			}
			media := &tg.MessageMediaDocument{Document: doc}
			m := &tg.Message{ID: 12, PeerID: &tg.PeerChannel{ChannelID: 5}, Media: media}
			f := &videoSaveFixture{t: t, data: &tg.MessagesChannelMessages{Messages: []tg.MessageClass{m}, Chats: []tg.ChatClass{ch}}}
			var want error
			switch variant {
			case "missing-chat":
				f.data.Chats = nil
				want = ErrVideoSaveUnavailable
			case "fallback-full":
				ch.Min = true
				f.chat = &tg.Channel{ID: 5}
			case "fallback-protected":
				f.data.Chats = nil
				f.chat = &tg.Channel{ID: 5, Noforwards: true}
				want = ErrVideoSaveProtected
			case "protected-chat":
				ch.Noforwards = true
				want = ErrVideoSaveProtected
			case "minimum":
				ch.Min = true
				want = ErrVideoSaveUnavailable
			case "wrong-peer":
				m.PeerID = &tg.PeerUser{UserID: 5}
				want = ErrVideoSaveUnavailable
			case "wrong-id":
				m.ID = 13
				want = ErrVideoSaveUnavailable
			case "changed-media":
				doc.ID = 457
				want = ErrVideoSaveUnavailable
			case "protected-message":
				m.Noforwards = true
				want = ErrVideoSaveProtected
			case "expiring-message":
				m.TTLPeriod = 30
				want = ErrVideoSaveProtected
			case "ephemeral-media":
				media.TTLSeconds = 10
				want = ErrVideoSaveProtected
			case "round":
				doc.Attributes[0].(*tg.DocumentAttributeVideo).RoundMessage = true
				want = ErrVideoSaveUnavailable
			}
			info, err := exactSavableVideo(t.Context(), f, &tg.InputPeerChannel{ChannelID: 5, AccessHash: 888}, "channel:5", 12, 456)
			if !errors.Is(err, want) || (want == nil && (info.Size != 100 || info.DocID != 456 || info.FileRef != "AQ==")) {
				t.Fatalf("export eligibility %v %+v; want %v", err, info, want)
			}
			if f.channel != 1 {
				t.Fatal("did not get one authoritative message")
			}
		})
	}
}
