package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

type videoSaveFixture struct {
	t                 *testing.T
	data              *tg.MessagesChannelMessages
	chat              *tg.Channel
	channel, fallback int
}

func (f *videoSaveFixture) UsersGetFullUser(context.Context, tg.InputUserClass) (*tg.UsersUserFull, error) {
	f.t.Fatal("group and channel saves must not look up a private user")
	return nil, nil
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
	for _, variant := range []string{"valid", "missing-chat", "fallback-full", "fallback-protected", "protected-chat", "minimum", "wrong-peer", "wrong-id", "changed-media", "paid", "protected-message", "expiring-message", "ephemeral-media", "round"} {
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
			case "paid":
				m.Media = &tg.MessageMediaPaidMedia{StarsAmount: 1}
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
			info, err := exactSavableVideo(t.Context(), f, &tg.InputPeerChannel{ChannelID: 5, AccessHash: 888}, "channel:5", 12, 456, 90)
			if !errors.Is(err, want) || (want == nil && (info.Size != 100 || info.DocID != 456 || info.FileRef != "AQ==")) {
				t.Fatalf("export eligibility %v %+v; want %v", err, info, want)
			}
			if f.channel != 1 {
				t.Fatal("did not get one authoritative message")
			}
		})
	}
}

type directVideoSaveFixture struct {
	videoSaveRPC // Unexpected group/channel namespace calls fail the test.
	t            *testing.T
	msg          *tg.Message
	full         *tg.UsersUserFull
	fullErr      error
	cancel       context.CancelFunc
	lookups      int
	messages     int
}

func (f *directVideoSaveFixture) MessagesGetMessages(_ context.Context, ids []tg.InputMessageClass) (tg.MessagesMessagesClass, error) {
	f.messages++
	if len(ids) != 1 || ids[0].(*tg.InputMessageID).ID != 12 {
		f.t.Fatal("wrong direct message")
	}
	return &tg.MessagesMessages{Messages: []tg.MessageClass{f.msg}}, nil
}

func (f *directVideoSaveFixture) UsersGetFullUser(_ context.Context, req tg.InputUserClass) (*tg.UsersUserFull, error) {
	f.lookups++
	u, ok := req.(*tg.InputUser)
	if !ok || u.UserID != 5 || u.AccessHash != 888 {
		f.t.Fatal("lookup did not use the exact private peer")
	}
	if f.cancel != nil {
		f.cancel()
	}
	return f.full, f.fullErr
}

func TestPrivateVideoSaveRequiresCurrentDialogProtectionProof(t *testing.T) {
	for _, c := range []struct {
		name     string
		want     error
		skipFull bool
	}{
		{"allowed", nil, false},
		{"enabled by us", ErrVideoSaveProtected, false},
		{"enabled by peer", ErrVideoSaveProtected, false},
		{"both flags", ErrVideoSaveProtected, false},
		{"absent reply", ErrVideoSaveUnavailable, false},
		{"missing user id", ErrVideoSaveUnavailable, false},
		{"mismatched user", ErrVideoSaveUnavailable, false},
		{"RPC failure", ErrVideoSaveUnavailable, false},
		{"cancel during lookup", context.Canceled, false},
		{"message protected", ErrVideoSaveProtected, true},
		{"message missing", ErrVideoSaveUnavailable, true},
		{"document replaced", ErrVideoSaveUnavailable, true},
		{"own Saved Messages", nil, true},
		{"own protected message", ErrVideoSaveProtected, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			doc := &tg.Document{ID: 456, AccessHash: 999, FileReference: []byte{1}, DCID: 2, Size: 100,
				MimeType: "video/mp4", Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeVideo{Duration: 30}}}
			f := &directVideoSaveFixture{
				t: t, msg: &tg.Message{ID: 12, PeerID: &tg.PeerUser{UserID: 5}, Media: &tg.MessageMediaDocument{Document: doc}},
				full: &tg.UsersUserFull{FullUser: tg.UserFull{ID: 5}},
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			selfID := int64(90)
			switch c.name {
			case "enabled by us":
				f.full.FullUser.NoforwardsMyEnabled = true
			case "enabled by peer":
				f.full.FullUser.NoforwardsPeerEnabled = true
			case "both flags":
				f.full.FullUser.NoforwardsMyEnabled, f.full.FullUser.NoforwardsPeerEnabled = true, true
			case "absent reply":
				f.full = nil
			case "missing user id":
				f.full.FullUser.ID = 0
			case "mismatched user":
				f.full.FullUser.ID = 6
			case "RPC failure":
				f.fullErr = errors.New("synthetic lookup failure")
			case "cancel during lookup":
				f.cancel = cancel
			case "message protected":
				f.msg.Noforwards = true
			case "message missing":
				f.msg.ID = 99
			case "document replaced":
				doc.ID = 457
			case "own Saved Messages":
				selfID = 5
			case "own protected message":
				selfID = 5
				f.msg.Noforwards = true
			}
			info, err := exactSavableVideo(ctx, f, &tg.InputPeerUser{UserID: 5, AccessHash: 888}, "user:5", 12, 456, selfID)
			if !errors.Is(err, c.want) {
				t.Fatalf("unexpected eligibility: %v; want %v", err, c.want)
			}
			if c.want == nil && (info.DocID != 456 || info.Size != 100 || info.FileRef == "") {
				t.Fatal("allowed video lost its exact live document")
			}
			if c.want != nil && (info.DocID != 0 || info.Size != 0 || info.FileRef != "") {
				t.Fatal("refused save returned usable download metadata")
			}
			wantLookups := 1
			if c.skipFull {
				wantLookups = 0
			}
			if f.messages != 1 || f.lookups != wantLookups {
				t.Fatalf("unexpected proof calls: messages %d, full-user %d", f.messages, f.lookups)
			}
		})
	}
}

// Group protection still comes from its chat entity, not from userFull.
func TestGroupVideoSaveRetainsChatProtection(t *testing.T) {
	peer := &tg.InputPeerChat{ChatID: 5}
	for _, restricted := range []bool{false, true} {
		chat := &tg.Chat{ID: 5, Noforwards: restricted}
		var want error
		if restricted {
			want = ErrVideoSaveProtected
		}
		// The embedded interface would fail the test if any RPC were used.
		if got := verifyVideoChat(t.Context(), &directVideoSaveFixture{}, peer, []tg.ChatClass{chat}, 90); !errors.Is(got, want) {
			t.Fatalf("group protection: %v; want %v", got, want)
		}
	}
}

func TestAutomaticVideoNameDoesNotUseSenderBasenameAndScopesCollisions(t *testing.T) {
	info := MediaInfo{DocID: 71, Name: "untrusted/another/clip.WEBM", Mime: "video/webm"}
	name := automaticVideoName(info, "channel:5", 12, 89)
	if !strings.HasPrefix(name, "Uno video 12 (") || !strings.HasSuffix(name, ".webm") || strings.Contains(name, "clip") || name != automaticVideoName(info, "channel:5", 12, 89) {
		t.Fatalf("name not stable and neutral: %q", name)
	}
	if name == automaticVideoName(info, "chat:5", 12, 89) || name == automaticVideoName(info, "channel:5", 12, 90) {
		t.Fatal("collision across chat or account")
	}
	info.Name = "not-a-format"
	info.Mime = "video/quicktime"
	if !strings.HasSuffix(automaticVideoName(info, "channel:5", 12, 89), ".mov") {
		t.Fatal("did not use recognized live media type")
	}
	info.Mime = "unknown"
	if automaticVideoName(info, "channel:5", 12, 89) != "" {
		t.Fatal("unknown video should request a filename instead of pretending to be MP4")
	}
}
