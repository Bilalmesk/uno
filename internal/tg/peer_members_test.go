package tg

import (
	"context"
	"encoding/json"
	"errors"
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
						&tg.ChannelParticipant{UserID: 11},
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
						&tg.User{ID: 11, FirstName: "Plain", LastName: "Member"},
						&tg.User{ID: 7, FirstName: "An", LastName: "Admin", Username: "an_admin"},
						&tg.User{ID: 5, FirstName: "The", LastName: "Owner"},
						&tg.User{ID: 9, FirstName: "Me"},
						// Min users carry an id and nothing worth drawing.
						&tg.User{ID: 13, Min: true},
					},
				}
				return nil
			}
		}),
	}})
	out, err := m.ChatPeerMembers(t.Context(), channel.Key)
	if err != nil || calls != 1 || requested != 300 {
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
	raw, _ := json.Marshal(out)
	for _, secret := range []string{"4242", "access_hash", "promoterID", "add_admins"} {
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
			return func(_ context.Context, _ bin.Encoder, out bin.Decoder) error {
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
