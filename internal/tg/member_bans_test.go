package tg

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tg"
)

type banFixture struct {
	authorized bool
	changed    bool
	revoked    bool
	checks     int
	listed     int
	target     tg.ChannelParticipantClass
	writes     []*tg.ChannelsEditBannedRequest
	refused    bool
}

func (f *banFixture) user() *tg.User {
	return &tg.User{ID: 12, FirstName: "Sam", AccessHash: 89374913, Phone: "private"}
}
func (f *banFixture) ChannelsGetParticipant(_ context.Context, r *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error) {
	if _, ok := r.Participant.(*tg.InputPeerSelf); ok {
		f.checks++
		return &tg.ChannelsChannelParticipant{Participant: &tg.ChannelParticipantAdmin{UserID: 7, AdminRights: tg.ChatAdminRights{BanUsers: f.authorized && (!f.revoked || f.checks == 1)}}}, nil
	}
	if r.Participant.(*tg.InputPeerUser).UserID != 12 {
		return nil, errors.New("wrong target")
	}
	p := f.target
	if f.changed {
		p = &tg.ChannelParticipantAdmin{UserID: 12}
	}
	return &tg.ChannelsChannelParticipant{Participant: p, Users: []tg.UserClass{f.user()}}, nil
}
func (f *banFixture) ChannelsGetParticipants(_ context.Context, r *tg.ChannelsGetParticipantsRequest) (tg.ChannelsChannelParticipantsClass, error) {
	f.listed++
	_, kicked := r.Filter.(*tg.ChannelParticipantsKicked)
	_, banned := f.target.(*tg.ChannelParticipantBanned)
	if kicked != banned || r.Limit != peerMembersLimit {
		return nil, errors.New("wrong filter")
	}
	return &tg.ChannelsChannelParticipants{Count: 3, Participants: []tg.ChannelParticipantClass{f.target, &tg.ChannelParticipantCreator{UserID: 7}, &tg.ChannelParticipantAdmin{UserID: 9}}, Users: []tg.UserClass{f.user()}}, nil
}
func (f *banFixture) ChannelsEditBanned(_ context.Context, r *tg.ChannelsEditBannedRequest) (tg.UpdatesClass, error) {
	f.writes = append(f.writes, r)
	if f.refused {
		return nil, errors.New("private")
	}
	return &tg.Updates{}, nil
}

func TestMemberBansCheckListAndDecision(t *testing.T) {
	ctx := t.Context()
	ch := &tg.InputChannel{ChannelID: 5}
	s := joinRequestSession{selfID: 7, current: func() bool { return true }}
	for _, banned := range []bool{false, true} {
		f := &banFixture{target: &tg.ChannelParticipant{UserID: 12, Date: 111}}
		if banned {
			f.target = &tg.ChannelParticipantBanned{Peer: &tg.PeerUser{UserID: 12}, Date: 222, BannedRights: tg.ChatBannedRights{ViewMessages: true}}
		}
		if rows, err := readBanMembers(ctx, f, ch, s, banned); err == nil || rows != nil || f.listed != 0 {
			t.Fatal("unauthorized list")
		}
		f.authorized = true
		rows, err := readBanMembers(ctx, f, ch, s, banned)
		if err != nil || len(rows) != 1 || rows[0].Name != "Sam" {
			t.Fatal("eligible list")
		}
		body, _ := json.Marshal(rows)
		if strings.Contains(string(body), "private") || strings.Contains(string(body), "89374913") {
			t.Fatal("private identity exposed")
		}
		row := rows[0]
		f.changed = true
		if _, err := applyMemberBan(ctx, f, ch, s, row, 0, s.current); err == nil || len(f.writes) > 0 {
			t.Fatal("promoted target")
		}
		f.changed = false
		f.checks, f.revoked = 0, true
		if _, err := applyMemberBan(ctx, f, ch, s, row, 0, s.current); err == nil || len(f.writes) > 0 {
			t.Fatal("revoked authority")
		}
		f.revoked = false
		if _, err := applyMemberBan(ctx, f, ch, s, row, 0, func() bool { return false }); err == nil || len(f.writes) > 0 {
			t.Fatal("retired review")
		}
		hours := 24
		if banned {
			hours = 0
		}
		// The end that was accepted comes back with the answer: a ban of thirty
		// days and a ban with no end are otherwise the same line on screen.
		until, err := applyMemberBan(ctx, f, ch, s, row, hours, s.current)
		if err != nil || len(f.writes) != 1 {
			t.Fatal("not written exactly once")
		}
		if until != f.writes[0].BannedRights.UntilDate || (hours == 0 && until != 0) {
			t.Fatalf("the accepted end was not reported: %d", until)
		}
		req := f.writes[0]
		target := req.Participant.(*tg.InputPeerUser)
		if req.Channel != ch || target.UserID != 12 || target.AccessHash != f.user().AccessHash || req.BannedRights.ViewMessages == banned {
			t.Fatal("wrong target or action")
		}
		if banned && !req.BannedRights.Zero() {
			t.Fatal("unban must clear all restrictions")
		}
		if !banned && (int64(req.BannedRights.UntilDate)-time.Now().Unix() < 86395 || int64(req.BannedRights.UntilDate)-time.Now().Unix() > 86400) {
			t.Fatal("duration changed")
		}
		f.refused = true
		if _, err := applyMemberBan(ctx, f, ch, s, row, hours, s.current); !errors.Is(err, ErrBanUnavailable) || len(f.writes) != 2 {
			t.Fatal("refusal was retried or hidden")
		}
	}
}
func TestMemberBanReviewIsOneUse(t *testing.T) {
	s := joinRequestSession{selfID: 7, self: &Self{ID: 7}}
	r := &memberBanReview{session: s, peer: "channel:1", expires: time.Now().Add(time.Minute), rows: map[string]BanMember{"handle": {Key: "user:12"}}}
	m := &Manager{banReview: r}
	for _, bad := range []struct{ peer, user, action string }{{"channel:2", "user:12", "ban"}, {"channel:1", "user:13", "ban"}, {"channel:1", "user:12", "unban"}} {
		if _, _, ok := m.takeBanMember(s, bad.peer, bad.user, "handle", bad.action); ok {
			t.Fatal("unbound token")
		}
	}
	for _, want := range []bool{true, false} {
		if _, _, ok := m.takeBanMember(s, "channel:1", "user:12", "handle", "ban"); ok != want {
			t.Fatal("token use mismatch")
		}
	}
}
