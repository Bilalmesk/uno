package tg

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// The roster is read from one RPC and projected into rows a list can draw: no
// access hashes, no users Telegram would not describe, and the owner and admins
// first because that is the order a person scans a member list in.
func TestChannelPeerMembersReadsOneRPCAndProjectsNamesOnly(t *testing.T) {
	m := dialogPageManager(t)
	channel := store.Peer{Key: "channel:300", Kind: store.KindChannel, ID: 300, AccessHash: 4242, Title: "Queue"}
	if err := m.st.UpsertPeer(channel); err != nil {
		t.Fatal(err)
	}
	m.state, m.self = StateReady, &Self{ID: 9}
	var calls int
	var requested int64
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				calls++
				// The caller's own row is read on its own: the page of the
				// roster may not contain the account at all.
				if ask, ok := in.(*tg.ChannelsGetParticipantRequest); ok {
					if _, self := ask.Participant.(*tg.InputPeerSelf); !self {
						t.Fatalf("the caller's row was read as %T", ask.Participant)
					}
					if ch, ok := ask.Channel.(*tg.InputChannel); !ok || ch.ChannelID != 300 {
						t.Fatalf("wrong channel for the caller's row: %+v", ask.Channel)
					}
					*out.(*tg.ChannelsChannelParticipant) = tg.ChannelsChannelParticipant{
						Participant: &tg.ChannelParticipantCreator{UserID: 9},
						Chats:       []tg.ChatClass{&tg.Channel{ID: 300, Megagroup: true, Forum: true}},
					}
					return nil
				}
				req, ok := in.(*tg.ChannelsGetParticipantsRequest)
				if !ok {
					t.Fatalf("unexpected request %T", in)
				}
				ch, ok := req.Channel.(*tg.InputChannel)
				if !ok || ch.ChannelID != 300 || ch.AccessHash != 4242 {
					t.Fatalf("wrong channel in request: %+v", req.Channel)
				}
				requested = ch.ChannelID
				box := out.(*tg.ChannelsChannelParticipantsBox)
				box.ChannelParticipants = &tg.ChannelsChannelParticipants{
					Count: 5,
					Participants: []tg.ChannelParticipantClass{
						// A real join date: this test is about one RPC and the name
						// projection, and its eligibility checks should show a member
						// who can actually be promoted.
						&tg.ChannelParticipant{UserID: 11, Date: 100},
						&tg.ChannelParticipant{UserID: 13},
						&tg.ChannelParticipantAdmin{UserID: 7, Rank: " Mod\u202e\n", PromotedBy: 5,
							AdminRights: tg.ChatAdminRights{BanUsers: true, ManageCall: true, ManageTopics: true}},
						&tg.ChannelParticipantCreator{UserID: 5},
						&tg.ChannelParticipantSelf{UserID: 9},
						// A banned row is a ban, not a member, and Telegram sends
						// it in the same list.
						&tg.ChannelParticipantBanned{},
					},
					Users: []tg.UserClass{
						&tg.User{ID: 11, FirstName: "Plain", LastName: "Member", AccessHash: 51},
						&tg.User{ID: 7, FirstName: "An", LastName: "Admin", Username: "an_admin", AccessHash: 52},
						&tg.User{ID: 5, FirstName: "The", LastName: "Owner", AccessHash: 53},
						&tg.User{ID: 9, FirstName: "Me", AccessHash: 54},
						// Min users carry an id and nothing worth drawing.
						&tg.User{ID: 13, Min: true},
					},
				}
				return nil
			}
		}),
	}})
	out, err := m.ChatPeerMembers(t.Context(), channel.Key)
	if err != nil || calls != 2 || requested != 300 {
		t.Fatalf("wrong call: calls=%d channel=%d err=%v", calls, requested, err)
	}
	if out.Total != 5 || !out.Live || out.Peer != channel.Key {
		t.Fatalf("wrong header: %+v", out)
	}
	if len(out.Members) != 4 {
		t.Fatalf("wrong number of rows: %+v", out.Members)
	}
	names := make([]string, 0, len(out.Members))
	for _, member := range out.Members {
		names = append(names, member.Name)
	}
	if strings.Join(names, ",") != "The Owner,An Admin,Plain Member,Me" {
		t.Fatalf("wrong order or wrong names: %v", names)
	}
	if !out.Members[0].Owner || !out.Members[0].Admin {
		t.Fatalf("the creator is not marked as the owner: %+v", out.Members[0])
	}
	if !out.Members[1].Admin || out.Members[1].Owner {
		t.Fatalf("the admin is not marked as an admin: %+v", out.Members[1])
	}
	if admin := out.Members[1]; admin.Rank != "Mod" || admin.PromotedBy != "The Owner" ||
		strings.Join(admin.Rights, ",") != "ban_users,manage_call,manage_topics" {
		t.Fatal("admin metadata did not match the live participant")
	}
	if len(out.Members[0].Rights) != 0 || len(out.Members[2].Rights) != 0 {
		t.Fatal("permissions were inferred or copied to another row")
	}
	if !out.Members[3].Self || out.Members[3].Admin {
		t.Fatalf("the account itself is not marked: %+v", out.Members[3])
	}
	if out.Members[1].Username != "an_admin" || out.Members[2].Username != "" {
		t.Fatalf("wrong usernames: %+v", out.Members)
	}
	// The roster says this account is a plain member; its own row says it is the
	// owner, and the answer follows its own row.
	if out.Viewer == nil || !out.Viewer.Owner || !out.Viewer.Admin {
		t.Fatalf("the caller's own rights were not read: %+v", out.Viewer)
	}
	if len(out.Viewer.Ceiling) == 0 {
		t.Fatalf("the caller may grant nothing: %+v", out.Viewer)
	}
	if out.Members[1].Editable || out.Members[1].EditBlocked != "managed" {
		t.Fatalf("an administrator Telegram will not let this account edit was offered: %+v", out.Members[1])
	}
	if !out.Members[2].Editable || out.Members[3].Editable {
		t.Fatalf("a plain member and the account itself were marked wrong: %+v %+v", out.Members[2], out.Members[3])
	}
	raw, _ := json.Marshal(out)
	for _, secret := range []string{"4242", "access_hash", "promoterID"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("unexpected information in the roster: %q", raw)
		}
	}
}

func TestChannelPeerMembersRequiresAFullPageResponse(t *testing.T) {
	m := dialogPageManager(t)
	channel := store.Peer{Key: "channel:300", Kind: store.KindChannel, ID: 300, AccessHash: 4242}
	if err := m.st.UpsertPeer(channel); err != nil {
		t.Fatal(err)
	}
	m.state, m.self = StateReady, &Self{ID: 9}
	var result tg.ChannelsChannelParticipantsClass = &tg.ChannelsChannelParticipantsNotModified{}
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				if _, ok := in.(*tg.ChannelsGetParticipantRequest); ok {
					*out.(*tg.ChannelsChannelParticipant) = tg.ChannelsChannelParticipant{
						Participant: &tg.ChannelParticipantCreator{UserID: 9},
					}
					return nil
				}
				out.(*tg.ChannelsChannelParticipantsBox).ChannelParticipants = result
				return nil
			}
		}),
	}})
	if _, err := m.ChatPeerMembers(t.Context(), channel.Key); !errors.Is(err, ErrPeerMembersUnavailable) {
		t.Fatalf("not modified without a cached roster: %v", err)
	}
	result = &tg.ChannelsChannelParticipants{}
	page, err := m.ChatPeerMembers(t.Context(), channel.Key)
	if err != nil || page.Members == nil || len(page.Members) != 0 || !page.Live {
		t.Fatalf("empty roster must serialize as an array: %+v, %v", page, err)
	}
}

// A basic group keeps its roster in the full-chat answer, with the creator and
// the admins as their own types.
func TestChatPeerMembersReadsTheFullChatRoster(t *testing.T) {
	m := dialogPageManager(t)
	chat := store.Peer{Key: "chat:77", Kind: store.KindChat, ID: 77, Title: "Build"}
	if err := m.st.UpsertPeer(chat); err != nil {
		t.Fatal(err)
	}
	m.state, m.self = StateReady, &Self{ID: 2}
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				req, ok := in.(*tg.MessagesGetFullChatRequest)
				if !ok || req.ChatID != 77 {
					t.Fatalf("unexpected request %T %+v", in, in)
				}
				*out.(*tg.MessagesChatFull) = tg.MessagesChatFull{
					FullChat: &tg.ChatFull{ID: 77, Participants: &tg.ChatParticipants{
						ChatID: 77,
						Participants: []tg.ChatParticipantClass{
							&tg.ChatParticipant{UserID: 4},
							&tg.ChatParticipantAdmin{UserID: 3},
							&tg.ChatParticipantCreator{UserID: 2},
						},
					}},
					Users: []tg.UserClass{
						&tg.User{ID: 2, FirstName: "Bilal"},
						&tg.User{ID: 3, FirstName: "Hamza"},
						&tg.User{ID: 4, FirstName: "Sara"},
					},
				}
				return nil
			}
		}),
	}})
	out, err := m.ChatPeerMembers(t.Context(), chat.Key)
	if err != nil {
		t.Fatal(err)
	}
	if out.Total != 3 || len(out.Members) != 3 {
		t.Fatalf("wrong roster size: %+v", out)
	}
	if out.Members[0].Name != "Bilal" || !out.Members[0].Owner || !out.Members[0].Self {
		t.Fatalf("the creator is not first or not marked: %+v", out.Members[0])
	}
	if out.Members[1].Name != "Hamza" || !out.Members[1].Admin {
		t.Fatalf("the admin is not second or not marked: %+v", out.Members[1])
	}
	if out.Members[2].Name != "Sara" || out.Members[2].Admin {
		t.Fatalf("the member is not last or wrongly marked: %+v", out.Members[2])
	}
}

// A user has no roster, and asking for one must not become a request.
func TestPeerMembersRefusesAUserWithoutACall(t *testing.T) {
	m := dialogPageManager(t)
	user := store.Peer{Key: "user:17", Kind: store.KindUser, ID: 17, AccessHash: 9, Title: "Someone"}
	if err := m.st.UpsertPeer(user); err != nil {
		t.Fatal(err)
	}
	m.state, m.self = StateReady, &Self{ID: 2}
	var calls int
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				calls++
				return nil
			}
		}),
	}})
	if _, err := m.ChatPeerMembers(t.Context(), user.Key); !errors.Is(err, ErrPeerMembersUnavailable) || calls != 0 {
		t.Fatalf("a user roster was fetched: calls=%d err=%v", calls, err)
	}
	if _, err := m.ChatPeerMembers(t.Context(), "channel:999"); !errors.Is(err, ErrPeerMembersUnavailable) || calls != 0 {
		t.Fatalf("an uncached peer was fetched: calls=%d err=%v", calls, err)
	}
	m.state = StateNeedPhone
	if _, err := m.ChatPeerMembers(t.Context(), user.Key); !errors.Is(err, ErrPeerMembersUnavailable) {
		t.Fatalf("a signed-out account answered a roster: %v", err)
	}
}

// The roster carries the editor's verdict, and every field that verdict needs
// has to survive the projection that builds each row. Written end to end through
// ChatPeerMembers because the first version of this test wrote canEdit into a
// literal: that proved the helper and said nothing about the projection, which
// was dropping canEdit and marking every administrator uneditable.
func TestPeerMembersCarryTheEditorsVerdict(t *testing.T) {
	const offered, none = "offered", "none"
	channel := store.Peer{Key: "channel:300", Kind: store.KindChannel, ID: 300, AccessHash: 4242, Title: "Queue"}
	participants := []tg.ChannelParticipantClass{
		// Editable: Telegram says this account may edit this administrator.
		&tg.ChannelParticipantAdmin{UserID: 7, Date: 100, CanEdit: true, Rank: "Mod",
			AdminRights: tg.ChatAdminRights{BanUsers: true}},
		// Not editable: Telegram says this account may not edit this one.
		&tg.ChannelParticipantAdmin{UserID: 8, Date: 100, CanEdit: false, Rank: "Mod",
			AdminRights: tg.ChatAdminRights{BanUsers: true}},
		// Editable by the owner, beyond the ceiling of an administrator.
		&tg.ChannelParticipantAdmin{UserID: 10, Date: 100, CanEdit: true, Rank: "Mod",
			AdminRights: tg.ChatAdminRights{BanUsers: true, ManageLinkedPeers: true}},
		&tg.ChannelParticipant{UserID: 11, Date: 100},
		// A paid subscription row: the editor refuses it, so the listing must.
		&tg.ChannelParticipant{UserID: 12, Date: 100, SubscriptionUntilDate: 500},
		// No join date: the freshness of the row is unknown, and unknown is
		// refused rather than assumed.
		&tg.ChannelParticipant{UserID: 13},
		// A row with no access hash cannot be written to either.
		&tg.ChannelParticipant{UserID: 14, Date: 100},
	}
	// A real row carries its flag word: a rights object built from booleans alone
	// has Flags == 0 and reads as carrying rights this build does not model.
	for _, raw := range participants {
		if a, ok := raw.(*tg.ChannelParticipantAdmin); ok {
			a.AdminRights.SetFlags()
		}
	}
	users := []tg.UserClass{
		&tg.User{ID: 7, FirstName: "An", AccessHash: 71}, &tg.User{ID: 8, FirstName: "Bo", AccessHash: 81},
		&tg.User{ID: 10, FirstName: "Ce", AccessHash: 101}, &tg.User{ID: 11, FirstName: "De", AccessHash: 111},
		&tg.User{ID: 12, FirstName: "Ed", AccessHash: 121}, &tg.User{ID: 13, FirstName: "Fe", AccessHash: 131},
		&tg.User{ID: 14, FirstName: "Ge"},
	}
	for _, tc := range []struct {
		name  string
		actor tg.ChannelParticipantClass
		deny  bool
		want  map[string]string
	}{
		{
			name:  "owner",
			actor: &tg.ChannelParticipantCreator{UserID: 9},
			want: map[string]string{
				"user:7": offered, "user:8": "managed", "user:10": offered,
				"user:11": offered, "user:12": "ineligible", "user:13": "ineligible", "user:14": "ineligible",
			},
		},
		{
			name:  "administrator with add_admins but not manage_linked_peers",
			actor: &tg.ChannelParticipantAdmin{UserID: 9, AdminRights: tg.ChatAdminRights{AddAdmins: true, BanUsers: true}},
			want: map[string]string{
				"user:7": offered, "user:8": "managed", "user:10": "rights",
				"user:11": offered, "user:12": "ineligible", "user:13": "ineligible", "user:14": "ineligible",
			},
		},
		{
			name:  "administrator without add_admins",
			actor: &tg.ChannelParticipantAdmin{UserID: 9, AdminRights: tg.ChatAdminRights{BanUsers: true}},
			want: map[string]string{
				"user:7": none, "user:8": none, "user:10": none, "user:11": none, "user:12": none, "user:13": none, "user:14": none,
			},
		},
		{
			// An unreadable caller row is unknown, and unknown is drawn as
			// nothing rather than as a guess.
			name: "caller row unavailable",
			deny: true,
			want: map[string]string{
				"user:7": none, "user:8": none, "user:10": none, "user:11": none, "user:12": none, "user:13": none, "user:14": none,
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := dialogPageManager(t)
			if err := m.st.UpsertPeer(channel); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 9}
			served := 0
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						switch req := in.(type) {
						case *tg.ChannelsGetParticipantsRequest:
							if ch, ok := req.Channel.(*tg.InputChannel); !ok || ch.ChannelID != 300 {
								t.Fatalf("wrong channel: %+v", req.Channel)
							}
							served = len(participants)
							out.(*tg.ChannelsChannelParticipantsBox).ChannelParticipants = &tg.ChannelsChannelParticipants{
								Count: len(participants), Participants: participants, Users: users,
							}
							return nil
						case *tg.ChannelsGetParticipantRequest:
							if _, self := req.Participant.(*tg.InputPeerSelf); !self {
								t.Fatalf("the caller's row was read as %T", req.Participant)
							}
							if tc.deny {
								return errors.New("unavailable")
							}
							*out.(*tg.ChannelsChannelParticipant) = tg.ChannelsChannelParticipant{
								Participant: tc.actor,
								Chats:       []tg.ChatClass{&tg.Channel{ID: 300, Megagroup: true, Forum: true}},
							}
							return nil
						}
						t.Fatalf("unexpected request %T", in)
						return nil
					}
				}),
			}})
			out, err := m.ChatPeerMembers(t.Context(), channel.Key)
			if err != nil {
				t.Fatal(err)
			}
			if tc.deny != (out.Viewer == nil) {
				t.Fatalf("viewer: %+v", out.Viewer)
			}
			// The rows that were actually served, and the rows that came back: a
			// form that disappears from the page or from the projection reddens
			// this instead of leaving a passing test about a shorter roster.
			if served != len(participants) {
				t.Fatalf("served %d rows, wanted %d", served, len(participants))
			}
			if len(out.Members) != len(participants) {
				t.Fatalf("rows: %+v", out.Members)
			}
			got := make([]string, 0, len(out.Members))
			for _, row := range out.Members {
				got = append(got, row.Key)
			}
			want := make([]string, 0, len(tc.want))
			for key := range tc.want {
				want = append(want, key)
			}
			sort.Strings(got)
			sort.Strings(want)
			if strings.Join(got, ",") != strings.Join(want, ",") {
				t.Fatalf("roster carried %v, wanted %v", got, want)
			}
			for _, row := range out.Members {
				want, ok := tc.want[row.Key]
				if !ok {
					t.Fatalf("unexpected row %s", row.Key)
				}
				switch want {
				case offered:
					if !row.Editable || row.EditBlocked != "" {
						t.Fatalf("%s was not offered: %+v", row.Key, row)
					}
				case none:
					if row.Editable || row.EditBlocked != "" {
						t.Fatalf("%s was offered to a caller that may not edit: %+v", row.Key, row)
					}
				default:
					if row.Editable || row.EditBlocked != want {
						t.Fatalf("%s wanted %q: %+v", row.Key, want, row)
					}
				}
			}
		})
	}
}

// One rule, and the editor applies it. adminEligible is what the listing asks to
// decide whether to offer the entry and what readAdminTarget asks before it
// writes; this fails if either side stops asking it.
func TestAdminEligibleIsTheOneRule(t *testing.T) {
	person := func(id int64, hash int64) *tg.User { return &tg.User{ID: id, FirstName: "Sam", AccessHash: hash} }
	plain := func(id int64, date int) tg.ChannelParticipantClass {
		return &tg.ChannelParticipant{UserID: id, Date: date}
	}
	admin := func(id int64, date int, canEdit bool) tg.ChannelParticipantClass {
		return &tg.ChannelParticipantAdmin{UserID: id, Date: date, CanEdit: canEdit, Rank: "Mod"}
	}
	unknown := admin(12, 100, true)
	unknown.(*tg.ChannelParticipantAdmin).AdminRights.SetFlags()
	unknown.(*tg.ChannelParticipantAdmin).AdminRights.Flags |= 1 << 20
	for _, tc := range []struct {
		name   string
		user   *tg.User
		target tg.ChannelParticipantClass
		want   bool
	}{
		{"joined member", person(12, 1234), plain(12, 100), true},
		{"member with no join date", person(12, 1234), plain(12, 0), false},
		{"paid subscription", person(12, 1234), &tg.ChannelParticipant{UserID: 12, Date: 100, SubscriptionUntilDate: 500}, false},
		{"member with no access hash", person(12, 0), plain(12, 100), false},
		{"member with no name", &tg.User{ID: 12, AccessHash: 1234}, plain(12, 100), false},
		{"editable administrator", person(12, 1234), admin(12, 100, true), true},
		{"editable administrator with no join date", person(12, 1234), admin(12, 0, true), false},
		{"administrator Telegram will not let us edit", person(12, 1234), admin(12, 100, false), false},
		{"administrator whose rights this build does not model", person(12, 1234), unknown, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := adminEligible(tc.user, tc.target); got != tc.want {
				t.Fatalf("adminEligible: %v, wanted %v", got, tc.want)
			}
			f := &adminGrantFixture{
				actor:   &tg.ChannelParticipantCreator{UserID: 7},
				target:  tc.target,
				user:    tc.user,
				channel: &tg.Channel{ID: 8, Megagroup: true},
			}
			s := joinRequestSession{selfID: 7, current: func() bool { return true }}
			_, err := readAdminTarget(t.Context(), f, &tg.InputChannel{ChannelID: 8}, s, "user:12")
			if (err == nil) != tc.want {
				t.Fatalf("the editor disagrees with the rule: %v", err)
			}
		})
	}
}

// One user with two rows, in either list and in any form, is an ambiguous identity:
// the listing offers nothing for that account while its neighbour is offered. Every
// form the pinned schema can put in either list is covered, so a form that stops
// counting reddens this rather than passing quietly.
func TestEverySecondRowFormIsNotOffered(t *testing.T) {
	channel := store.Peer{Key: "channel:300", Kind: store.KindChannel, ID: 300, AccessHash: 4242}
	for _, tc := range []struct {
		name       string
		rows       []tg.ChannelParticipantClass
		users      []tg.UserClass
		wantServed int
	}{
		{
			name: "ban beside a membership",
			rows: []tg.ChannelParticipantClass{
				&tg.ChannelParticipant{UserID: 11, Date: 100},
				&tg.ChannelParticipantBanned{Peer: &tg.PeerUser{UserID: 11}, Date: 100,
					BannedRights: tg.ChatBannedRights{ViewMessages: true}},
				&tg.ChannelParticipant{UserID: 12, Date: 100},
			},
			users: []tg.UserClass{
				&tg.User{ID: 11, FirstName: "An", AccessHash: 71},
				&tg.User{ID: 12, FirstName: "Bo", AccessHash: 81},
			},
			wantServed: 3,
		},
		{
			name: "left beside a membership",
			rows: []tg.ChannelParticipantClass{
				&tg.ChannelParticipant{UserID: 11, Date: 100},
				&tg.ChannelParticipantLeft{Peer: &tg.PeerUser{UserID: 11}},
				&tg.ChannelParticipant{UserID: 12, Date: 100},
			},
			users: []tg.UserClass{
				&tg.User{ID: 11, FirstName: "An", AccessHash: 71},
				&tg.User{ID: 12, FirstName: "Bo", AccessHash: 81},
			},
			wantServed: 3,
		},
		{
			name: "the same user row twice",
			rows: []tg.ChannelParticipantClass{
				&tg.ChannelParticipant{UserID: 11, Date: 100},
				&tg.ChannelParticipant{UserID: 12, Date: 100},
			},
			users: []tg.UserClass{
				&tg.User{ID: 11, FirstName: "An", AccessHash: 71},
				&tg.User{ID: 11, FirstName: "An", AccessHash: 71},
				&tg.User{ID: 12, FirstName: "Bo", AccessHash: 81},
			},
			wantServed: 2,
		},
		{
			name: "an empty user row beside the real one",
			rows: []tg.ChannelParticipantClass{
				&tg.ChannelParticipant{UserID: 11, Date: 100},
				&tg.ChannelParticipant{UserID: 12, Date: 100},
			},
			users: []tg.UserClass{
				&tg.User{ID: 11, FirstName: "An", AccessHash: 71},
				&tg.UserEmpty{ID: 11},
				&tg.User{ID: 12, FirstName: "Bo", AccessHash: 81},
			},
			wantServed: 2,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := dialogPageManager(t)
			if err := m.st.UpsertPeer(channel); err != nil {
				t.Fatal(err)
			}
			m.state, m.self = StateReady, &Self{ID: 9}
			served := 0
			m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
				telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
					return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
						switch in.(type) {
						case *tg.ChannelsGetParticipantsRequest:
							served = len(tc.rows)
							out.(*tg.ChannelsChannelParticipantsBox).ChannelParticipants = &tg.ChannelsChannelParticipants{
								Count: len(tc.rows), Participants: tc.rows, Users: tc.users,
							}
							return nil
						case *tg.ChannelsGetParticipantRequest:
							*out.(*tg.ChannelsChannelParticipant) = tg.ChannelsChannelParticipant{
								Participant: &tg.ChannelParticipantCreator{UserID: 9},
								Chats:       []tg.ChatClass{&tg.Channel{ID: 300, Megagroup: true, Forum: true}},
							}
							return nil
						}
						t.Fatalf("unexpected request %T", in)
						return nil
					}
				}),
			}})
			out, err := m.ChatPeerMembers(t.Context(), channel.Key)
			if err != nil {
				t.Fatal(err)
			}
			// The page that was actually served, so a row that never arrived
			// cannot make this pass.
			if served != tc.wantServed {
				t.Fatalf("served %d rows, wanted %d", served, tc.wantServed)
			}
			seen := make(map[string]bool, len(out.Members))
			for _, row := range out.Members {
				seen[row.Key] = true
				switch row.Key {
				case "user:11":
					if row.Editable || row.EditBlocked == "" {
						t.Fatalf("an ambiguous identity was offered: %+v", row)
					}
				case "user:12":
					if !row.Editable {
						t.Fatalf("a single row was refused: %+v", row)
					}
				}
			}
			if !seen["user:11"] || !seen["user:12"] {
				t.Fatalf("the roster did not carry both rows: %v", seen)
			}
		})
	}
}

// Every form guards its pointer, including the two that reach through Peer: a
// typed nil in the interface is a row that names nobody, not a panic.
func TestParticipantUserIDSurvivesTypedNilRows(t *testing.T) {
	for _, row := range []tg.ChannelParticipantClass{
		nil,
		(*tg.ChannelParticipant)(nil),
		(*tg.ChannelParticipantSelf)(nil),
		(*tg.ChannelParticipantAdmin)(nil),
		(*tg.ChannelParticipantCreator)(nil),
		(*tg.ChannelParticipantBanned)(nil),
		(*tg.ChannelParticipantLeft)(nil),
	} {
		if got := participantUserID(row); got != 0 {
			t.Fatalf("a nil row named user %d", got)
		}
	}
	if got := peerUserID(nil); got != 0 {
		t.Fatalf("a nil peer named user %d", got)
	}
}
