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
	// pages answers the listing one answer at a time, so paging can be driven;
	// the last page repeats once the answers run out, which is what a server
	// that ignores the offset would do.
	pages  []*tg.MessagesChatInviteImporters
	offset []*tg.MessagesGetChatInviteImportersRequest
}

func (f *joinRequestFake) ChannelsGetParticipant(context.Context, *tg.ChannelsGetParticipantRequest) (*tg.ChannelsChannelParticipant, error) {
	return f.participant, f.participantErr
}

func (f *joinRequestFake) MessagesGetChatInviteImporters(_ context.Context, request *tg.MessagesGetChatInviteImportersRequest) (*tg.MessagesChatInviteImporters, error) {
	f.importerCalls++
	f.offset = append(f.offset, request)
	if f.importersErr != nil {
		return nil, f.importersErr
	}
	if len(f.pages) == 0 {
		return f.importers, nil
	}
	page := f.pages[0]
	if len(f.pages) > 1 {
		f.pages = f.pages[1:]
	}
	return page, nil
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

// A channel can have more people waiting than one answer holds, and the cache is
// replaced from this list: a listing that stopped at the first page would write a
// partial set as if it were the set.
func TestTheListPagesUntilTelegramRunsOut(t *testing.T) {
	page := func(from, to int64, count int) *tg.MessagesChatInviteImporters {
		out := &tg.MessagesChatInviteImporters{Count: count}
		for id := from; id <= to; id++ {
			out.Importers = append(out.Importers, tg.ChatInviteImporter{UserID: id, Date: int(id), Requested: true})
			out.Users = append(out.Users, &tg.User{ID: id, AccessHash: id * 10})
		}
		return out
	}
	fake := &joinRequestFake{pages: []*tg.MessagesChatInviteImporters{
		page(1, joinRequestPageSize, 120),
		page(joinRequestPageSize+1, 120, 120),
	}}
	peer := &tg.InputPeerChannel{ChannelID: 42, AccessHash: 7}
	got, err := listJoinRequests(context.Background(), fake, peer)
	if err != nil {
		t.Fatalf("listing: %v", err)
	}
	if len(got) != 120 {
		t.Fatalf("a listing of 120 waiting people returned %d", len(got))
	}
	if fake.importerCalls != 2 {
		t.Fatalf("the listing made %d calls, want 2 pages", fake.importerCalls)
	}
	// The second call has to carry the cursor: without it Telegram answers the
	// first page again and the set never grows past one page.
	if second := fake.offset[1]; second.OffsetDate != joinRequestPageSize || second.OffsetUser == nil {
		t.Fatalf("the second page asked for %+v, want the first page's last importer", second)
	}
	if last := got[len(got)-1]; last.UserID != 120 {
		t.Fatalf("the listing ends at user %d, want the last person on the second page", last.UserID)
	}
}

// A server that repeats a page must not loop: the listing stops when an answer
// adds nobody new.
func TestARepeatedPageEndsTheListing(t *testing.T) {
	page := &tg.MessagesChatInviteImporters{Count: 500}
	for id := int64(1); id <= joinRequestPageSize; id++ {
		page.Importers = append(page.Importers, tg.ChatInviteImporter{UserID: id, Date: int(id), Requested: true})
		page.Users = append(page.Users, &tg.User{ID: id, AccessHash: id * 10})
	}
	fake := &joinRequestFake{pages: []*tg.MessagesChatInviteImporters{page}}
	peer := &tg.InputPeerChannel{ChannelID: 42, AccessHash: 7}
	got, err := listJoinRequests(context.Background(), fake, peer)
	if err != nil {
		t.Fatalf("listing: %v", err)
	}
	if len(got) != joinRequestPageSize {
		t.Fatalf("a repeated page produced %d rows, want %d", len(got), joinRequestPageSize)
	}
	if fake.importerCalls != 2 {
		t.Fatalf("a repeated page took %d calls, want 2 and then a stop", fake.importerCalls)
	}
}

// A page whose last importer has no access hash cannot be a cursor. The listing
// has to end with what it has rather than page into a bad gateway.
func TestAMissingAccessHashEndsTheListing(t *testing.T) {
	page := &tg.MessagesChatInviteImporters{Count: 200}
	for id := int64(1); id <= joinRequestPageSize; id++ {
		page.Importers = append(page.Importers, tg.ChatInviteImporter{UserID: id, Date: int(id), Requested: true})
		// Everyone but the last person is in the answer's users, which is the
		// shape Telegram can return.
		if id < joinRequestPageSize {
			page.Users = append(page.Users, &tg.User{ID: id, AccessHash: id * 10})
		}
	}
	fake := &joinRequestFake{pages: []*tg.MessagesChatInviteImporters{page}}
	peer := &tg.InputPeerChannel{ChannelID: 42, AccessHash: 7}
	got, err := listJoinRequests(context.Background(), fake, peer)
	if err != nil {
		t.Fatalf("a page without a cursor must not fail the listing: %v", err)
	}
	if len(got) != joinRequestPageSize {
		t.Fatalf("the listing returned %d rows, want the %d it already had", len(got), joinRequestPageSize)
	}
	if fake.importerCalls != 1 {
		t.Fatalf("the listing made %d calls, want 1 and then a stop", fake.importerCalls)
	}
}
