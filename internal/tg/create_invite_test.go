package tg

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/gotd/td/tg"
)

type inviteExportFixture struct {
	joinRequestFake
	writes int
	reply  func(*tg.MessagesExportChatInviteRequest) (tg.ExportedChatInviteClass, error)
}

func (f *inviteExportFixture) MessagesExportChatInvite(_ context.Context, r *tg.MessagesExportChatInviteRequest) (tg.ExportedChatInviteClass, error) {
	f.writes++
	return f.reply(r)
}

func TestCreateInviteChecksLiveAuthorityAndNeverRotates(t *testing.T) {
	ctx := t.Context()
	ch := &tg.InputChannel{ChannelID: 12, AccessHash: 19}
	peer := &tg.InputPeerChannel{ChannelID: 12, AccessHash: 19}
	active := true
	session := joinRequestSession{selfID: 42, current: func() bool { return active }}
	f := &inviteExportFixture{}
	run := func(o InviteOptions) (string, error) { return exportInvite(ctx, f, session, ch, peer, o) }
	options := InviteOptions{Title: "Guests", Hours: 24, Uses: 1}
	for _, record := range []tg.ChannelParticipantClass{
		&tg.ChannelParticipant{UserID: 42},
		&tg.ChannelParticipantAdmin{UserID: 42, AdminRights: tg.ChatAdminRights{BanUsers: true}},
		&tg.ChannelParticipantCreator{UserID: 43},
	} {
		f.participant = &tg.ChannelsChannelParticipant{Participant: record}
		if link, err := run(options); link != "" || !errors.Is(err, ErrJoinRequestsNotAdmin) || f.writes != 0 {
			t.Fatal("unverified admin could export")
		}
	}
	f.participant = &tg.ChannelsChannelParticipant{Participant: &tg.ChannelParticipantAdmin{UserID: 42, AdminRights: tg.ChatAdminRights{InviteUsers: true}}}
	for _, o := range []InviteOptions{{Approval: true, Uses: 1}, {Hours: -1}, {Uses: 100000}, {Title: "bad\nname"}} {
		if _, err := run(o); err == nil || f.writes != 0 {
			t.Fatal("accepted invalid options")
		}
	}
	const expected = "https://t.me/+fixture_A"
	f.reply = func(r *tg.MessagesExportChatInviteRequest) (tg.ExportedChatInviteClass, error) {
		left := int64(r.ExpireDate) - time.Now().Unix()
		if r.Peer != peer || r.LegacyRevokePermanent || r.RequestNeeded || r.Title != "Guests" || r.UsageLimit != 1 || left < 86395 || left > 86400 {
			t.Fatal("unexpected create request")
		}
		return &tg.ChatInviteExported{Link: expected, AdminID: 42, Title: r.Title, ExpireDate: r.ExpireDate, UsageLimit: 1}, nil
	}
	if link, err := run(options); err != nil || link != expected || f.writes != 1 {
		t.Fatal("limited invite was not returned")
	}
	options = InviteOptions{Approval: true}
	f.reply = func(r *tg.MessagesExportChatInviteRequest) (tg.ExportedChatInviteClass, error) {
		if !r.RequestNeeded || r.UsageLimit != 0 {
			t.Fatal("incorrect approval request")
		}
		return &tg.ChatInviteExported{Link: expected, AdminID: 42}, nil
	}
	if link, err := run(options); link != "" || err != ErrInviteNotConfirmed || f.writes != 2 {
		t.Fatal("weaker options were accepted or retried")
	}
	f.reply = func(r *tg.MessagesExportChatInviteRequest) (tg.ExportedChatInviteClass, error) {
		active = false
		return &tg.ChatInviteExported{Link: expected, AdminID: 42, RequestNeeded: true}, nil
	}
	if link, err := run(options); link != "" || err != ErrInviteNotConfirmed || f.writes != 3 {
		t.Fatal("link escaped a retired account")
	}
}
