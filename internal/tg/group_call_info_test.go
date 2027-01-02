package tg

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
	"uno/internal/store"
)

type groupCallFixture struct {
	peerProfileFixture
	response tg.GroupCallClass
	requests []*tg.PhoneGetGroupCallRequest
}

func (f *groupCallFixture) PhoneGetGroupCall(_ context.Context, req *tg.PhoneGetGroupCallRequest) (*tg.PhoneGroupCall, error) {
	f.requests = append(f.requests, req)
	if f.response == nil {
		return nil, errors.New("fixture unavailable")
	}
	return &tg.PhoneGroupCall{Call: f.response, Users: []tg.UserClass{&tg.User{ID: 3, FirstName: "unrelated-person"}}}, nil
}

func TestGroupCallMetadataNeverJoinsOrDisclosesTransport(t *testing.T) {
	ref := &tg.InputGroupCall{ID: 12345678, AccessHash: 987654321}
	chat := &tg.ChatFull{ID: 7}
	channel := &tg.ChannelFull{ID: 8}
	call := &tg.GroupCall{ID: ref.ID, AccessHash: ref.AccessHash, ParticipantsCount: 9}
	call.SetTitle(" Weekly\n\u202e ")
	f := &groupCallFixture{response: call}
	f.basic = &tg.MessagesChatFull{FullChat: chat, Chats: []tg.ChatClass{&tg.Chat{ID: 7}}}
	f.group = &tg.MessagesChatFull{FullChat: channel, Chats: []tg.ChatClass{&tg.Channel{ID: 8, Megagroup: true}}}
	basic := store.Peer{Key: "chat:7", Kind: store.KindChat, ID: 7}
	group := store.Peer{Key: "channel:8", Kind: store.KindChannel, ID: 8}
	if p, ok := fetchPeerProfile(t.Context(), f, basic, 2); !ok || p.GroupCall != nil || len(f.requests) != 0 {
		t.Fatal("profile without a call made a call lookup")
	}
	chat.SetCall(ref)
	channel.SetCall(ref)
	for i, peer := range []store.Peer{basic, group} {
		if i == 1 {
			call.SetScheduleDate(1900000000)
		}
		p, ok := fetchPeerProfile(t.Context(), f, peer, 2)
		if !ok || p.GroupCall == nil || p.GroupCall.Title != "Weekly" || p.GroupCall.Participants != 9 || p.GroupCall.Scheduled != call.ScheduleDate {
			t.Fatal("missing or incorrect group call details")
		}
		if len(f.requests) != i+1 || f.requests[i].Call != ref || f.requests[i].Limit != 0 {
			t.Fatal("expected one metadata request without participant rows")
		}
		raw, err := json.Marshal(p)
		if err != nil || strings.Contains(string(raw), "12345678") || strings.Contains(string(raw), "987654321") || strings.Contains(string(raw), "unrelated-person") {
			t.Fatal("raw call data leaked to the profile")
		}
	}
	for _, f.response = range []tg.GroupCallClass{nil, &tg.GroupCallDiscarded{ID: ref.ID}, &tg.GroupCall{ID: 99}, &tg.GroupCall{ID: ref.ID, ParticipantsCount: -1}} {
		p, ok := fetchPeerProfile(t.Context(), f, group, 2)
		if !ok || p.GroupCall != nil || cachedPeerProfile(group).GroupCall != nil {
			t.Fatal("invalid or unavailable call must leave only the profile")
		}
	}
}
