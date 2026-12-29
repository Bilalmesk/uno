package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/bin"
	wire "github.com/gotd/td/tg"
)

// Exercise the pinned TL encoder/decoder rather than just Go struct literals.
// All peers and replies are disposable local fixtures; never call Telegram.
func TestDiscussionDot33DecodedPair(t *testing.T) {
	source := &wire.PeerChannel{ChannelID: 10}
	foreign := &wire.PeerChannel{ChannelID: 70}
	for _, tc := range []struct {
		name string
		last wire.PeerClass
		lastPost int
		origin wire.PeerClass
		originPost int
		linked int64
		want bool
	}{
		{"exact last hop foreign origin", source, 17, foreign, 400, 99, true},
		{"absent pair same origin", nil, 0, source, 17, 99, true},
		{"absent pair foreign origin", nil, 0, foreign, 400, 99, true},
		{"explicit zero matching original", source, 0, source, 17, 99, false},
		{"explicit zero foreign original", source, 0, foreign, 400, 99, false},
		{"negative last hop", source, -1, source, 17, 99, false},
		{"wrong last post matching original", source, 18, source, 17, 99, false},
		{"wrong channel same number", foreign, 17, source, 17, 99, false},
		{"wrong peer kind same number", &wire.PeerUser{UserID: 10}, 17, source, 17, 99, false},
		{"valid pair but different exact linked group", source, 17, foreign, 400, 88, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			original := wire.MessageFwdHeader{Date: 123456}
			original.SetFromID(tc.origin)
			original.SetChannelPost(tc.originPost)
			if tc.last != nil {
				original.SetSavedFromPeer(tc.last)
				original.SetSavedFromMsgID(tc.lastPost)
			}
			var buf bin.Buffer
			if err := original.Encode(&buf); err != nil {
				t.Fatal(err)
			}
			var decoded wire.MessageFwdHeader
			if err := decoded.Decode(&buf); err != nil {
				t.Fatal(err)
			}
			_, peerPresent := decoded.GetSavedFromPeer()
			lastPost, postPresent := decoded.GetSavedFromMsgID()
			if peerPresent != (tc.last != nil) || postPresent != peerPresent || (postPresent && lastPost != tc.lastPost) {
				t.Fatalf("decoded pair: peerPresent=%v postPresent=%v lastPost=%d", peerPresent, postPresent, lastPost)
			}
			post := &wire.Message{ID: 17, PeerID: source}
			replies := wire.MessageReplies{Comments: true, Replies: 2}
			replies.SetChannelID(tc.linked)
			post.SetReplies(replies)
			root := &wire.Message{ID: 555, PeerID: &wire.PeerChannel{ChannelID: 99}}
			root.SetFromID(source)
			root.SetFwdFrom(decoded)
			api := &fakeDiscussionRPC{reply: &wire.MessagesDiscussionMessage{
				Messages: []wire.MessageClass{post, root},
				Chats: []wire.ChatClass{&wire.Channel{ID: 99, AccessHash: 42, Megagroup: true}},
			}}
			got, err := discussionManager(t).discussion(context.Background(), api, live(), "channel:10", 17)
			if len(api.calls) != 1 || api.calls[0].MsgID != 17 {
				t.Fatalf("unexpected synthetic call sequence: %v", api.calls)
			}
			if tc.want {
				if err != nil || got != (DiscussionTarget{PeerKey: "channel:99", MsgID: 555}) {
					t.Fatalf("target=%+v error=%v", got, err)
				}
			} else if !errors.Is(err, ErrCommentsClosed) || got != (DiscussionTarget{}) {
				t.Fatalf("unexpected target=%+v error=%v", got, err)
			}
		})
	}
}
