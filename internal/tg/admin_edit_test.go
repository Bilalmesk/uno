package tg

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
)

type adminGrantFixture struct {
	actor  tg.ChannelParticipantClass
	target tg.ChannelParticipantClass
	user   *tg.User
	extra  []tg.ChannelParticipantClass
	// extraUsers adds more user rows for the same page, so a doubled identity can
	// be built without a second fixture.
	extraUsers []tg.UserClass
	channel    *tg.Channel
	writes     []*tg.ChannelsEditAdminRequest
	refused    bool
}

func (f *adminGrantFixture) ChannelsGetParticipant(_ context.Context, r *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error) {
	if _, ok := r.Participant.(*tg.InputPeerSelf); !ok {
		return nil, errors.New("wrong actor")
	}
	return &tg.ChannelsChannelParticipant{Participant: f.actor}, nil
}
func (f *adminGrantFixture) ChannelsGetParticipants(_ context.Context, r *tg.ChannelsGetParticipantsRequest) (tg.ChannelsChannelParticipantsClass, error) {
	person := f.user
	if person == nil {
		person = &tg.User{ID: 12, FirstName: "Sam", AccessHash: 1234}
	}
	rows := append([]tg.ChannelParticipantClass{f.target}, f.extra...)
	people := append([]tg.UserClass{person}, f.extraUsers...)
	return &tg.ChannelsChannelParticipants{Participants: rows, Users: people}, nil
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

// An administrator holding a right the ceiling did not model could not be
// edited by anyone, the owner included, and the refusal blamed the reader's own
// rights. Both flags the editor can write are inside the ceiling now, and a
// save keeps the one the target already holds instead of dropping it.
func TestAdminEditorCoversRightsTheCeilingDidNotModel(t *testing.T) {
	for _, held := range []string{"manage_linked_peers", "other"} {
		target := &tg.ChannelParticipantAdmin{UserID: 12, Date: 100, CanEdit: true, Rank: "Team",
			AdminRights: tg.ChatAdminRights{BanUsers: true}}
		if held == "manage_linked_peers" {
			target.AdminRights.ManageLinkedPeers = true
		} else {
			target.AdminRights.Other = true
		}
		target.AdminRights.SetFlags()
		f := &adminGrantFixture{
			actor:   &tg.ChannelParticipantCreator{UserID: 7},
			target:  target,
			channel: &tg.Channel{ID: 8, Megagroup: true},
		}
		s := joinRequestSession{selfID: 7, current: func() bool { return true }}
		ch := &tg.InputChannel{ChannelID: 8}
		got, err := readAdminTarget(t.Context(), f, ch, s, "user:12")
		if err != nil {
			t.Fatalf("the owner cannot edit an administrator holding %s: %v", held, err)
		}
		change := AdminChange{Action: "save", Rank: "Team", Rights: []string{"ban_users", held}}
		if err := saveAdmin(t.Context(), f, ch, s, "user:12", got, change, s.current); err != nil {
			t.Fatalf("the owner cannot save %s: %v", held, err)
		}
		req := f.writes[len(f.writes)-1]
		if held == "manage_linked_peers" && !req.AdminRights.ManageLinkedPeers {
			t.Fatal("the right the target already held was dropped on save")
		}
		if held == "other" && !req.AdminRights.Other {
			t.Fatal("the right the target already held was dropped on save")
		}
	}
}

// An administrator may only hand on what they hold. A target holding a right
// outside the caller's ceiling is refused for that reason, which is a fact
// about the target and not about the caller's own rights.
func TestAdminEditorNamesTheRightItCannotGrant(t *testing.T) {
	target := &tg.ChannelParticipantAdmin{UserID: 12, Date: 100, CanEdit: true, Rank: "Team",
		AdminRights: tg.ChatAdminRights{BanUsers: true, ManageLinkedPeers: true}}
	target.AdminRights.SetFlags()
	f := &adminGrantFixture{
		actor:   &tg.ChannelParticipantAdmin{UserID: 7, AdminRights: tg.ChatAdminRights{AddAdmins: true, BanUsers: true}},
		target:  target,
		channel: &tg.Channel{ID: 8, Megagroup: true},
	}
	s := joinRequestSession{selfID: 7, current: func() bool { return true }}
	_, err := readAdminTarget(t.Context(), f, &tg.InputChannel{ChannelID: 8}, s, "user:12")
	if !errors.Is(err, ErrAdminBeyondCeiling) {
		t.Fatalf("the refusal does not name the real reason: %v", err)
	}
	if !strings.Contains(ErrAdminBeyondCeiling.Error(), "rights you cannot grant") {
		t.Fatalf("the refusal does not say what is wrong: %q", ErrAdminBeyondCeiling)
	}
}

// The editor refuses an account the roster names twice, in any combination of
// forms, and accepts the same account once the second row is gone. Every form the
// pinned schema can put in the participants list is covered, so a form that stops
// counting is a visible failure here.
func TestAdminEditorRefusesAnAmbiguousIdentity(t *testing.T) {
	for _, tc := range []struct {
		name  string
		extra tg.ChannelParticipantClass
	}{
		{"ban beside a membership", &tg.ChannelParticipantBanned{Peer: &tg.PeerUser{UserID: 12}, Date: 100,
			BannedRights: tg.ChatBannedRights{ViewMessages: true}}},
		{"left beside a membership", &tg.ChannelParticipantLeft{Peer: &tg.PeerUser{UserID: 12}}},
		{"second administrator row", &tg.ChannelParticipantAdmin{UserID: 12, Date: 100, CanEdit: true, Rank: "Mod"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &adminGrantFixture{
				actor:   &tg.ChannelParticipantCreator{UserID: 7},
				target:  &tg.ChannelParticipant{UserID: 12, Date: 100},
				extra:   []tg.ChannelParticipantClass{tc.extra},
				channel: &tg.Channel{ID: 8, Megagroup: true},
			}
			s := joinRequestSession{selfID: 7, current: func() bool { return true }}
			ch := &tg.InputChannel{ChannelID: 8}
			if _, err := readAdminTarget(t.Context(), f, ch, s, "user:12"); err == nil {
				t.Fatal("an ambiguous identity was accepted")
			}
			// The positive control: the same target with the second row gone.
			f.extra = nil
			if _, err := readAdminTarget(t.Context(), f, ch, s, "user:12"); err != nil {
				t.Fatalf("a single row was refused: %v", err)
			}
		})
	}
}

// The same account named twice in the users list is ambiguous too: the editor
// refuses it, and accepts the same target once the second row is gone.
func TestAdminEditorRefusesADoubledUserRow(t *testing.T) {
	// Both forms the users list carries: a second User, and a UserEmpty, which is
	// a row for the account even though it describes nothing.
	for _, tc := range []struct {
		name string
		row  tg.UserClass
	}{
		{"second user row", &tg.User{ID: 12, FirstName: "Sam", AccessHash: 1234}},
		{"empty user row", &tg.UserEmpty{ID: 12}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &adminGrantFixture{
				actor:      &tg.ChannelParticipantCreator{UserID: 7},
				target:     &tg.ChannelParticipant{UserID: 12, Date: 100},
				extraUsers: []tg.UserClass{tc.row},
				channel:    &tg.Channel{ID: 8, Megagroup: true},
			}
			s := joinRequestSession{selfID: 7, current: func() bool { return true }}
			ch := &tg.InputChannel{ChannelID: 8}
			if _, err := readAdminTarget(t.Context(), f, ch, s, "user:12"); err == nil {
				t.Fatal("a doubled user row was accepted")
			}
			f.extraUsers = nil
			if _, err := readAdminTarget(t.Context(), f, ch, s, "user:12"); err != nil {
				t.Fatalf("a single user row was refused: %v", err)
			}
		})
	}
}
