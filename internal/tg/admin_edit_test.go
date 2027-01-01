package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
)

type adminGrantFixture struct {
	actor   tg.ChannelParticipantClass
	target  tg.ChannelParticipantClass
	channel *tg.Channel
	writes  []*tg.ChannelsEditAdminRequest
	refused bool
}

func (f *adminGrantFixture) ChannelsGetParticipant(_ context.Context, r *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error) {
	if _, ok := r.Participant.(*tg.InputPeerSelf); !ok {
		return nil, errors.New("wrong actor")
	}
	return &tg.ChannelsChannelParticipant{Participant: f.actor}, nil
}
func (f *adminGrantFixture) ChannelsGetParticipants(_ context.Context, r *tg.ChannelsGetParticipantsRequest) (tg.ChannelsChannelParticipantsClass, error) {
	return &tg.ChannelsChannelParticipants{Participants: []tg.ChannelParticipantClass{f.target}, Users: []tg.UserClass{&tg.User{ID: 12, FirstName: "Sam", AccessHash: 1234}}}, nil
}
func (f *adminGrantFixture) ChannelsGetChannels(context.Context, []tg.InputChannelClass) (tg.MessagesChatsClass, error) {
	return &tg.MessagesChats{Chats: []tg.ChatClass{f.channel}}, nil
}
func (f *adminGrantFixture) ChannelsEditAdmin(_ context.Context, r *tg.ChannelsEditAdminRequest) (tg.UpdatesClass, error) {
	f.writes = append(f.writes, r)
	if f.refused {
		return nil, errors.New("private")
	}
	return &tg.Updates{}, nil
}

func TestAdminEditorHonorsLiveGrantCeiling(t *testing.T) {
	actor := &tg.ChannelParticipantAdmin{UserID: 7, AdminRights: tg.ChatAdminRights{AddAdmins: true, InviteUsers: true, BanUsers: true}}
	target := &tg.ChannelParticipantAdmin{UserID: 12, Date: 100, CanEdit: true, Rank: "Team", AdminRights: tg.ChatAdminRights{InviteUsers: true, BanUsers: true}}
	target.AdminRights.SetFlags()
	f := &adminGrantFixture{actor: actor, target: target, channel: &tg.Channel{ID: 8, Megagroup: true}}
	ch := &tg.InputChannel{ChannelID: 8}
	s := joinRequestSession{selfID: 7, current: func() bool { return true }}
	got, err := readAdminTarget(t.Context(), f, ch, s, "user:12")
	if err != nil || !got.existing || got.ceiling.DeleteMessages || !got.ceiling.InviteUsers {
		t.Fatal("bad grant intersection")
	}
	save := func(change AdminChange) error {
		return saveAdmin(t.Context(), f, ch, s, "user:12", got, change, s.current)
	}
	change := AdminChange{Action: "save", Rank: "Team", Rights: []string{"invite_users"}}
	for _, bad := range []AdminChange{
		{Action: "save"}, {Action: "save", Rights: []string{"invite_users", "invite_users"}},
		{Action: "save", Rights: []string{"delete_messages"}}, {Action: "save", Rights: []string{"invented"}},
		{Action: "save", Rights: []string{"invite_users"}, Rank: "\u202eAdmin"},
		{Action: "dismiss", Rights: []string{"invite_users"}},
	} {
		if save(bad) == nil {
			t.Fatal("accepted invalid edit")
		}
	}
	actor.AdminRights.AddAdmins = false
	if save(change) == nil {
		t.Fatal("lost admin privilege")
	}
	actor.AdminRights.AddAdmins = true
	target.CanEdit = false
	if save(change) == nil {
		t.Fatal("protected admin")
	}
	target.CanEdit = true
	target.Rank = "Other"
	if save(change) == nil {
		t.Fatal("overwrote intervening change")
	}
	target.Rank = "Team"
	if len(f.writes) != 0 {
		t.Fatal("unexpected mutation")
	}
	if save(change) != nil || len(f.writes) != 1 {
		t.Fatal("edit failed")
	}
	req := f.writes[0]
	req.AdminRights.SetFlags()
	if _, set := req.GetRank(); set || req.AdminRights.Flags.Has(4) || !req.AdminRights.InviteUsers || req.UserID.(*tg.InputUser).UserID != 12 {
		t.Fatal("permission survived or target changed")
	}
	change.Rank = ""
	if save(change) != nil {
		t.Fatal("title removal")
	}
	if rank, set := f.writes[1].GetRank(); !set || rank != "" {
		t.Fatal("missing explicit title clear")
	}
	f.refused = true
	if save(AdminChange{Action: "dismiss"}) != ErrAdminEdit || len(f.writes) != 3 || !f.writes[2].AdminRights.Zero() {
		t.Fatal("dismissal retried or not empty")
	}
}

func TestPromotionIsScopedToChatType(t *testing.T) {
	f := &adminGrantFixture{actor: &tg.ChannelParticipantCreator{UserID: 7}, target: &tg.ChannelParticipant{UserID: 12, Date: 10}, channel: &tg.Channel{ID: 8, Broadcast: true}}
	ch := &tg.InputChannel{ChannelID: 8}
	s := joinRequestSession{selfID: 7, current: func() bool { return true }}
	got, err := readAdminTarget(t.Context(), f, ch, s, "user:12")
	if err != nil || got.existing || got.ceiling.PinMessages || !got.ceiling.PostMessages || got.ceiling.ManageTopics {
		t.Fatal("channel ceiling")
	}
	if _, err := adminRequest(got, AdminChange{Action: "dismiss"}); err == nil {
		t.Fatal("dismissed a regular user")
	}
	if err := saveAdmin(t.Context(), f, ch, s, "user:12", got, AdminChange{Action: "save", Rights: []string{"post_messages"}}, s.current); err != nil || len(f.writes) != 1 || !f.writes[0].AdminRights.PostMessages || f.writes[0].AdminRights.AddAdmins {
		t.Fatal("promotion broadened")
	}
	f.channel = &tg.Channel{ID: 8, Megagroup: true, Forum: true}
	group, err := readAdminTarget(t.Context(), f, ch, s, "user:12")
	if err != nil || group.ceiling.PostMessages || !group.ceiling.ManageTopics || !group.ceiling.ManageCall {
		t.Fatal("forum ceiling")
	}
	f.target = &tg.ChannelParticipantCreator{UserID: 12}
	if _, err := readAdminTarget(t.Context(), f, ch, s, "user:12"); err == nil {
		t.Fatal("owner was editable")
	}
}
