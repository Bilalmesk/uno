package tg

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// joinRequestFake answers the read calls this file makes, and records whether
// a refusal was retried (it must not be).
type joinRequestFake struct {
	participant    *tg.ChannelsChannelParticipant
	participantErr error
	importers      *tg.MessagesChatInviteImporters
	importersErr   error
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

func TestOnlyACreatorOrAnAdminWithTheInviteRightCounts(t *testing.T) {
	channel := &tg.InputChannel{ChannelID: 42, AccessHash: 7}
	for _, test := range []struct {
		name        string
		participant tg.ChannelParticipantClass
		want        bool
	}{
		{name: "creator", participant: &tg.ChannelParticipantCreator{UserID: 1}, want: true},
		{name: "admin with invite users", participant: &tg.ChannelParticipantAdmin{UserID: 1, AdminRights: tg.ChatAdminRights{InviteUsers: true}}, want: true},
		// An admin who may delete messages but not invite people cannot decide
		// who gets in, and the record is what says so.
		{name: "admin without it", participant: &tg.ChannelParticipantAdmin{UserID: 1, AdminRights: tg.ChatAdminRights{DeleteMessages: true}}},
		{name: "plain member", participant: &tg.ChannelParticipant{UserID: 9}},
	} {
		t.Run(test.name, func(t *testing.T) {
			fake := &joinRequestFake{participant: &tg.ChannelsChannelParticipant{Participant: test.participant}}
			admin, err := channelAdmin(context.Background(), fake, channel, 1)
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

func TestJoinRequestRefusalMapsToTypedStatus(t *testing.T) {
	err := joinRequestError(tgerr.New(400, "CHAT_ADMIN_REQUIRED"))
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

}

// A channel can have more people waiting than one answer holds. A listing that
// stopped at the first page would present an incomplete set.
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
	var first bin.Buffer
	if err := fake.offset[0].Encode(&first); err != nil {
		t.Errorf("first page must carry the pinned TL empty-user cursor: %v", err)
	}
	if _, ok := fake.offset[0].OffsetUser.(*tg.InputUserEmpty); !ok {
		t.Errorf("first page cursor must be empty, not an applicant: %T", fake.offset[0].OffsetUser)
	}
	second := fake.offset[1]
	cursor, ok := second.OffsetUser.(*tg.InputUser)
	if !ok || cursor.UserID != 100 || cursor.AccessHash != 1000 || second.OffsetDate != 100 {
		t.Fatalf("the second page did not use the first page's last applicant")
	}
	if last := got[len(got)-1]; last.UserID != 120 {
		t.Fatalf("the listing ends at user %d, want the last person on the second page", last.UserID)
	}
}

// A server that repeats a page must not loop: the listing stops when an answer
// adds nobody new.
func TestARepeatedPageIsNotACompleteListing(t *testing.T) {
	page := &tg.MessagesChatInviteImporters{Count: 500}
	for id := int64(1); id <= joinRequestPageSize; id++ {
		page.Importers = append(page.Importers, tg.ChatInviteImporter{UserID: id, Date: int(id), Requested: true})
		page.Users = append(page.Users, &tg.User{ID: id, AccessHash: id * 10})
	}
	fake := &joinRequestFake{pages: []*tg.MessagesChatInviteImporters{page}}
	peer := &tg.InputPeerChannel{ChannelID: 42, AccessHash: 7}
	got, err := listJoinRequests(context.Background(), fake, peer)
	if err == nil || got != nil {
		t.Fatal("a repeated incomplete page must not be accepted as the waiting set")
	}
	if fake.importerCalls != 2 {
		t.Fatalf("a repeated page took %d calls, want 2 and then a stop", fake.importerCalls)
	}
}

// A page whose last importer has no access hash cannot be a cursor. The listing
// cannot supply proof of a complete waiting set.
func TestAMissingAccessHashCannotCompleteTheListing(t *testing.T) {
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
	if err == nil || got != nil {
		t.Fatal("an incomplete page without a cursor must not be accepted as the waiting set")
	}
	if fake.importerCalls != 1 {
		t.Fatalf("the listing made %d calls, want 1 and then a stop", fake.importerCalls)
	}
}

func TestJoinRequestsRequireACompleteConsistentWaitingSet(t *testing.T) {
	peer := &tg.InputPeerChannel{ChannelID: 42, AccessHash: 7}
	person := tg.ChatInviteImporter{UserID: 4, Date: 101, Requested: true}
	user := &tg.User{ID: 4, AccessHash: 40}
	for _, tc := range []struct {
		name string
		page *tg.MessagesChatInviteImporters
	}{
		{"missing remainder", &tg.MessagesChatInviteImporters{Count: 2, Importers: []tg.ChatInviteImporter{person}, Users: []tg.UserClass{user}}},
		{"not a pending request", &tg.MessagesChatInviteImporters{Count: 1, Importers: []tg.ChatInviteImporter{{UserID: 4, Date: 101}}}},
		{"duplicate rows", &tg.MessagesChatInviteImporters{Count: 2, Importers: []tg.ChatInviteImporter{person, person}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := listJoinRequests(context.Background(), &joinRequestFake{importers: tc.page}, peer)
			if err == nil || got != nil {
				t.Errorf("incomplete or inconsistent live data was treated as a complete set")
			}
		})
	}
	got, err := listJoinRequests(context.Background(), &joinRequestFake{
		importers: &tg.MessagesChatInviteImporters{},
	}, peer)
	if err != nil || got == nil || len(got) != 0 {
		t.Errorf("an explicit empty live set must remain a valid complete listing: %v", err)
	}
}

func TestJoinRequestsRetainOnlyCurrentlyAuthorizedSessionResults(t *testing.T) {
	for _, tc := range []struct {
		name       string
		change     string
		want       error
		permission int
		listings   int
	}{
		{"still authorized", "", nil, 2, 1},
		{"permission removed while listing", "revoked", ErrJoinRequestsNotAdmin, 2, 1},
		{"same account signs in again while listing", "sign-in", ErrMessageActionStale, 1, 1},
		{"permission answer names another user", "wrong identity", ErrJoinRequestsNotAdmin, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := dialogPageManager(t)
			if err := m.st.UpsertPeer(store.Peer{Key: "channel:42", Kind: store.KindChannel, ID: 42, AccessHash: 7}); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 2}
			m.profileVerified.Store(true)
			var permission, listings int
			m.client = telegram.NewClient(1, "unused-local-fixture", telegram.Options{
				Middlewares: []telegram.Middleware{telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						switch in.(type) {
						case *tg.ChannelsGetParticipantRequest:
							permission++
							var participant tg.ChannelParticipantClass = &tg.ChannelParticipantAdmin{
								UserID: 2, AdminRights: tg.ChatAdminRights{InviteUsers: true},
							}
							if tc.change == "wrong identity" {
								participant = &tg.ChannelParticipantCreator{UserID: 3}
							} else if tc.change == "revoked" && listings != 0 {
								participant = &tg.ChannelParticipant{UserID: 2}
							}
							*out.(*tg.ChannelsChannelParticipant) = tg.ChannelsChannelParticipant{Participant: participant}
						case *tg.MessagesGetChatInviteImportersRequest:
							listings++
							if tc.change == "sign-in" {
								if err := m.setSelf(&tg.User{ID: 2, Photo: &tg.UserProfilePhotoEmpty{}}); err != nil {
									t.Fatal(err)
								}
							}
							*out.(*tg.MessagesChatInviteImporters) = tg.MessagesChatInviteImporters{
								Count: 1, Importers: []tg.ChatInviteImporter{{UserID: 9, Date: 1, Requested: true}},
								Users: []tg.UserClass{&tg.User{ID: 9, FirstName: "Synthetic applicant"}},
							}
						default:
							t.Fatalf("unexpected non-read RPC: %T", in)
						}
						return nil
					}
				})},
			})
			rows, stillCurrent, err := m.JoinRequests(t.Context(), "2", "channel:42")
			if !errors.Is(err, tc.want) || permission != tc.permission || listings != tc.listings {
				t.Errorf("unexpected match: err=%v, permission checks=%d, list calls=%d", err, permission, listings)
			}
			if tc.want != nil && (rows != nil || stillCurrent != nil) || tc.want == nil && (len(rows) != 1 || rows[0].UserID != 9) {
				t.Error("a live result was withheld or published under the wrong authorization")
			}
			if tc.want == nil {
				if stillCurrent == nil || !stillCurrent() {
					t.Fatal("the result lost its exact live session check")
				}
				if err := m.setSelf(&tg.User{ID: 2, Photo: &tg.UserProfilePhotoEmpty{}}); err != nil || stillCurrent() {
					t.Fatal("a result was still current after the same account signed in again")
				}
			}
		})
	}
}

func TestJoinRequestPaginationRejectsCountDriftAndRespectsPageBudget(t *testing.T) {
	peer := &tg.InputPeerChannel{ChannelID: 42, AccessHash: 7}
	page := func(id int, count int) *tg.MessagesChatInviteImporters {
		return &tg.MessagesChatInviteImporters{
			Count: count, Importers: []tg.ChatInviteImporter{{UserID: int64(id), Date: id, Requested: true}},
			Users: []tg.UserClass{&tg.User{ID: int64(id), AccessHash: int64(id * 10)}},
		}
	}
	check := func(t *testing.T, pages []*tg.MessagesChatInviteImporters, calls int) {
		t.Helper()
		fake := &joinRequestFake{pages: pages}
		got, err := listJoinRequests(t.Context(), fake, peer)
		if !errors.Is(err, ErrJoinRequestsIncomplete) || got != nil || fake.importerCalls != calls {
			t.Errorf("incomplete list: result=%t err=%v pages requested=%d want=%d", got != nil, err, fake.importerCalls, calls)
		}
	}
	t.Run("reported total drifts", func(t *testing.T) {
		check(t, []*tg.MessagesChatInviteImporters{page(3, 2), page(2, 3)}, 2)
	})
	t.Run("reported total exceeds maximum", func(t *testing.T) {
		check(t, []*tg.MessagesChatInviteImporters{page(1, 2001)}, 1)
	})
	t.Run("distinct short pages must still stop", func(t *testing.T) {
		var pages []*tg.MessagesChatInviteImporters
		for id := 21; id >= 1; id-- {
			pages = append(pages, page(id, 21))
		}
		check(t, pages, 20)
	})
}

func TestJoinDecisionVerifiesTheReviewedRequestOnce(t *testing.T) {
	for _, scenario := range []string{"approve", "decline", "withdrawn", "new request", "changed details", "revoked", "new login", "wrong user", "other channel", "other account", "missing hash", "relisted", "expired", "ambiguous user"} {
		t.Run(scenario, func(t *testing.T) {
			m := dialogPageManager(t)
			dispatcher := tg.NewUpdateDispatcher()
			m.dispatcher = &dispatcher
			const key = "channel:42"
			if err := m.st.UpsertPeer(store.Peer{Key: key, Kind: store.KindChannel, ID: 42, AccessHash: 7}); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 2}
			m.profileVerified.Store(true)
			var admin, lists, sent int
			approve := scenario != "decline"
			m.client = telegram.NewClient(1, "unused-local-fixture", telegram.Options{
				Middlewares: []telegram.Middleware{telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						switch req := in.(type) {
						case *tg.ChannelsGetParticipantRequest:
							admin++
							right := scenario != "revoked" || admin < 4
							*out.(*tg.ChannelsChannelParticipant) = tg.ChannelsChannelParticipant{
								Participant: &tg.ChannelParticipantAdmin{UserID: 2, AdminRights: tg.ChatAdminRights{InviteUsers: right}},
							}
						case *tg.MessagesGetChatInviteImportersRequest:
							lists++
							applicant := &tg.User{ID: 9, AccessHash: 12345, FirstName: "Synthetic applicant"}
							info := tg.ChatInviteImporter{UserID: 9, Date: 101, Requested: true}
							users := []tg.UserClass{applicant}
							if lists > 1 {
								switch scenario {
								case "withdrawn":
									*out.(*tg.MessagesChatInviteImporters) = tg.MessagesChatInviteImporters{}
									return nil
								case "new request":
									info.Date++
								case "changed details":
									info.About = "changed"
								case "missing hash":
									applicant.AccessHash = 0
								case "ambiguous user":
									users = append(users, applicant)
								}
							}
							*out.(*tg.MessagesChatInviteImporters) = tg.MessagesChatInviteImporters{
								Count: 1, Importers: []tg.ChatInviteImporter{info}, Users: users,
							}
						case *tg.MessagesHideChatJoinRequestRequest:
							sent++
							who, ok := req.UserID.(*tg.InputUser)
							if !ok || who.UserID != 9 || who.AccessHash != 12345 || req.Approved != approve ||
								folderPeerKey(req.Peer, 0) != key || lists != 2 || admin != 4 {
								t.Fatalf("unexpected decision %+v after %d lists and %d authority checks", req, lists, admin)
							}
							out.(*tg.UpdatesBox).Updates = &tg.Updates{}
						default:
							t.Fatalf("unexpected RPC %T", in)
						}
						return nil
					}
				})},
			})
			rows, current, err := m.JoinRequests(t.Context(), "2", key)
			if err != nil || len(rows) != 1 || rows[0].Revision == "" || !current() {
				t.Fatalf("review failed: %v", err)
			}
			account, peer, user := "2", key, "user:9"
			switch scenario {
			case "wrong user":
				user = "user:10"
			case "other channel":
				peer = "channel:43"
			case "other account":
				account = "3"
			case "new login":
				if err := m.setSelf(&tg.User{ID: 2, Photo: &tg.UserProfilePhotoEmpty{}}); err != nil {
					t.Fatal(err)
				}
			case "expired":
				m.joinReview.expires = time.Time{}
			case "relisted":
				if _, _, err := m.JoinRequests(t.Context(), "2", key); err != nil {
					t.Fatal(err)
				}
			}
			decide := func() error {
				return m.DecideJoinRequest(t.Context(), account, peer, user, rows[0].Revision, approve)
			}
			err = decide()
			if scenario == "approve" || scenario == "decline" {
				if err != nil || sent != 1 {
					t.Fatalf("decision: %v (%d calls)", err, sent)
				}
				if decide() == nil || sent != 1 {
					t.Fatal("replayed a consumed selection")
				}
			} else if err == nil || sent != 0 {
				t.Fatalf("invalid review reached mutation: %v (%d calls)", err, sent)
			}
		})
	}
}
