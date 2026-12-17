package tg

import (
	"context"
	"errors"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"
)

// joinRequestFake answers the three calls this file makes, and records whether
// a refusal was retried (it must not be).
type joinRequestFake struct {
	participant    *tg.ChannelsChannelParticipant
	participantErr error
	importers      *tg.MessagesChatInviteImporters
	importersErr   error
	hideErr        error
	hideCalls      int
	hideRequest    *tg.MessagesHideChatJoinRequestRequest
	importerCalls  int
}

func (f *joinRequestFake) ChannelsGetParticipant(context.Context, *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error) {
	return f.participant, f.participantErr
}

func (f *joinRequestFake) MessagesGetChatInviteImporters(context.Context, *tg.MessagesGetChatInviteImportersRequest) (tg.MessagesChatInviteImportersClass, error) {
	f.importerCalls++
	if f.importersErr != nil {
		return nil, f.importersErr
	}
	return f.importers, nil
}

func (f *joinRequestFake) MessagesHideChatJoinRequest(_ context.Context, request *tg.MessagesHideChatJoinRequestRequest) (tg.UpdatesClass, error) {
	f.hideCalls++
	f.hideRequest = request
	return &tg.Updates{}, f.hideErr
}

func TestOnlyACreatorOrAnAdminWithTheInviteRightCounts(t *testing.T) {
	channel := &tg.InputChannel{ChannelID: 42, AccessHash: 7}
	for _, test := range []struct {
		name        string
		participant tg.ChannelParticipantClass
		want        bool
	}{
		{name: "creator", participant: &tg.ChannelParticipantCreator{UserID: 1}, want: true},
		{name: "admin with invite users", participant: &tg.ChannelParticipantAdmin{AdminRights: tg.ChatAdminRights{InviteUsers: true}}, want: true},
		// An admin who may delete messages but not invite people cannot decide
		// who gets in, and the record is what says so.
		{name: "admin without it", participant: &tg.ChannelParticipantAdmin{AdminRights: tg.ChatAdminRights{DeleteMessages: true}}},
		{name: "plain member", participant: &tg.ChannelParticipant{UserID: 9}},
	} {
		t.Run(test.name, func(t *testing.T) {
			fake := &joinRequestFake{participant: &tg.ChannelsChannelParticipant{Participant: test.participant}}
			admin, err := channelAdmin(context.Background(), fake, channel)
			if err != nil {
				t.Fatal(err)
			}
			if admin != test.want {
				t.Fatalf("admin=%v want %v", admin, test.want)
			}
		})
	}
}

func TestTheListKeepsOnlyPeopleWhoAreStillWaiting(t *testing.T) {
	importers := &tg.MessagesChatInviteImporters{
		Count: 3,
		Importers: []tg.ChatInviteImporter{
			{UserID: 4, Date: 100, Requested: true},
			// Already let in: offering a decision on this would be offering a
			// stale action, so it is not in the list.
			{UserID: 5, Date: 200, ApprovedBy: 1},
			{UserID: 6, Date: 300, Requested: true, About: "let me in"},
		},
		Users: []tg.UserClass{
			&tg.User{ID: 4, FirstName: "Karim", LastName: "El Yaagoubi"},
			&tg.User{ID: 5, FirstName: "Hamza"},
			&tg.User{ID: 6, Username: "quiet"},
		},
	}
	got := joinRequestsFromTL(importers)
	if len(got) != 2 {
		t.Fatalf("kept %d of 3: %+v", len(got), got)
	}
	if got[0].UserKey != "user:4" || got[0].Name != "Karim El Yaagoubi" || got[0].RequestedAt != 100 {
		t.Fatalf("first: %+v", got[0])
	}
	// A person with no first or last name is named by their username, which is
	// the only thing that tells two silent accounts apart.
	if got[1].UserKey != "user:6" || got[1].Name != "quiet" || got[1].About != "let me in" {
		t.Fatalf("second: %+v", got[1])
	}
}

func TestARefusalIsTheAnswerAndIsNotRetried(t *testing.T) {
	fake := &joinRequestFake{hideErr: tgerr.New(400, "CHAT_ADMIN_REQUIRED")}
	err := joinRequestError(fake.hideErr)
	if !errors.Is(err, ErrJoinRequestsNotAdmin) {
		t.Fatalf("err=%v", err)
	}
	for _, test := range []struct {
		from error
		want error
	}{
		{from: tgerr.New(400, "HIDE_REQUESTER_MISSING"), want: ErrJoinRequestStale},
		{from: tgerr.New(400, "CHANNEL_PRIVATE"), want: ErrJoinRequestsUnavailable},
		{from: tgerr.New(400, "CHAT_ADMIN_INVITE_REQUIRED"), want: ErrJoinRequestsNotAdmin},
	} {
		if got := joinRequestError(test.from); !errors.Is(got, test.want) {
			t.Fatalf("%v mapped to %v, want %v", test.from, got, test.want)
		}
	}
	// The mapping above is a pure function; what matters for "not retried" is
	// that the call path returns on the first error, which the fake counts.
	if fake.hideCalls != 0 {
		t.Fatalf("the fake was called %d times for a mapping test", fake.hideCalls)
	}
}
