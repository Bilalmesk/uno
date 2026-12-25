package tg

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestPeerProfileUsesExactReadOnlyRPCAndKeepsLiveFieldsOutOfCache(t *testing.T) {
	m := dialogPageManager(t)
	contact := true
	cached := store.Peer{Key: "user:17", Kind: store.KindUser, ID: 17, AccessHash: 555, Contact: &contact,
		Title: "Saved display name", Phone: "12025550119", PhotoID: 123}
	if err := m.st.UpsertPeer(cached); err != nil {
		t.Fatal(err)
	}
	before, err := m.st.GetPeer(cached.Key)
	if err != nil {
		t.Fatal(err)
	}
	m.state, m.self = StateReady, &Self{ID: 2}
	var calls int
	var live *tg.UsersUserFull
	var rpcErr error
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				calls++
				req, ok := in.(*tg.UsersGetFullUserRequest)
				if !ok {
					t.Fatalf("profile issued a different RPC: %T", in)
				}
				id, ok := req.ID.(*tg.InputUser)
				if !ok || id.UserID != 17 || id.AccessHash != 555 {
					t.Fatalf("unexpected peer: %v", req.ID)
				}
				if rpcErr != nil {
					return rpcErr
				}
				*out.(*tg.UsersUserFull) = *live
				return nil
			}
		}),
	}})
	user := &tg.User{ID: 17, FirstName: "Sample", LastName: "Contact", Contact: true, MutualContact: true, Username: "typed_profile"}
	user.SetPhoto(&tg.UserProfilePhoto{PhotoID: 123})
	user.SetPhone("12025550101")
	live = &tg.UsersUserFull{FullUser: tg.UserFull{ID: 17}, Users: []tg.UserClass{
		&tg.User{ID: 99, FirstName: "Unrelated secret"}, user,
	}}
	live.FullUser.SetAbout("First line\nSecond line <script>plain text</script>")
	if _, err := m.ChatPeerProfile(t.Context(), "user:99"); !errors.Is(err, ErrPeerProfileUnavailable) || calls != 0 {
		t.Fatalf("uncached arbitrary peer fetched: calls=%d err=%v", calls, err)
	}
	out, err := m.ChatPeerProfile(t.Context(), cached.Key)
	if err != nil || calls != 1 || !out.Live || !out.Contact || !out.Mutual || !out.Avatar || out.Kind != "user" ||
		out.Name != "Sample Contact" || out.Username != "typed_profile" || out.Phone != "+12025550101" || out.About != live.FullUser.About {
		t.Fatalf("wrong direct projection: %+v, %v", out, err)
	}
	raw, _ := json.Marshal(out)
	for _, secret := range []string{"access_hash", "Unrelated secret", "12025550119", "joined_by_request", "photo_id"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("unexpected information in projection: %q", raw)
		}
	}
	// The numeric peer id is part of the projection as a decimal string so the
	// local "Show peer ID in profile" setting can show it without rounding;
	// the access hash is still nowhere in the payload (no such key, and the
	// cached projection never stores it in a field that could leak).
	if out.PeerID != "17" {
		t.Fatalf("peer id = %q, want 17", out.PeerID)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil || fields["peer_id"] != "17" {
		t.Fatalf("peer_id field: %v (%v)", fields["peer_id"], err)
	}
	if _, has := fields["access_hash"]; has {
		t.Fatalf("access hash key in projection: %s", raw)
	}
	after, _ := m.st.GetPeer(cached.Key)
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("a read-only profile updated local identity: before=%+v after=%+v", before, after)
	}
	user.Contact = false
	out, err = m.ChatPeerProfile(t.Context(), cached.Key)
	if err != nil || out.Phone != "" || out.Contact || out.Mutual {
		t.Fatalf("non-contact phone was shared: %+v, %v", out, err)
	}
	user.Contact = true
	user.SetPhone("")
	user.SetPhoto(&tg.UserProfilePhoto{PhotoID: 144})
	out, err = m.ChatPeerProfile(t.Context(), cached.Key)
	if err != nil || (out.Phone != "" || out.Avatar) {
		t.Fatalf("missing Telegram phone or changed photo fell back to old value: %+v, %v", out, err)
	}
	rpcErr = errors.New("offline synthetic raw detail")
	out, err = m.ChatPeerProfile(t.Context(), cached.Key)
	if err != nil || out.Live || out.Phone != "" || out.About != "" || out.Name != cached.Title || !out.Contact {
		t.Fatalf("offline fallback leaked live fields: %+v, %v", out, err)
	}
}

func TestPeerProfileKeepsConfirmedDeletionWhenLoadedOrRefreshed(t *testing.T) {
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	const key = "user:17"
	if err := m.st.UpsertPeer(store.Peer{
		Key: key, Kind: store.KindUser, ID: 17, AccessHash: 555, Title: "Previous fixture name",
	}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				calls++
				if _, ok := in.(*tg.UsersGetFullUserRequest); !ok {
					t.Fatalf("unexpected RPC %T", in)
				}
				if err := m.cacheUserEntity(&tg.User{ID: 17, Deleted: true}); err != nil {
					t.Fatal(err)
				}
				*out.(*tg.UsersUserFull) = tg.UsersUserFull{
					FullUser: tg.UserFull{ID: 17},
					Users:    []tg.UserClass{&tg.User{ID: 17, FirstName: "Previous fixture name"}},
				}
				return nil
			}
		}),
	}})
	want := PeerProfile{Peer: key, Kind: "deleted"}
	for i := 0; i < 2; i++ {
		got, err := m.ChatPeerProfile(t.Context(), key)
		if got != want || err != nil || calls != 1 {
			t.Errorf("profile read %d after deletion: got %+v, %v, with %d calls; want %+v and no repeated lookup", i+1, got, err, calls, want)
		}
	}
}

func TestCachedPeerProfileOmitsGeneratedNumericName(t *testing.T) {
	const id int64 = 987654321012345678
	p := store.Peer{Key: fmt.Sprintf("user:%d", id), Kind: store.KindUser, ID: id}
	p.Title = fmt.Sprintf("User %d", id)
	if cached := cachedPeerProfile(p); cached.Name != "" {
		t.Fatalf("numeric fallback exposed as a name: %q", cached.Name)
	}
	p.Title = "User 24"
	if cached := cachedPeerProfile(p); cached.Name != p.Title {
		t.Fatalf("display name incorrectly suppressed: %q", cached.Name)
	}
}

type peerProfileFixture struct {
	user  *tg.UsersUserFull
	basic *tg.MessagesChatFull
	group *tg.MessagesChatFull
	calls []string
}

func (f *peerProfileFixture) UsersGetFullUser(_ context.Context, p tg.InputUserClass) (*tg.UsersUserFull, error) {
	f.calls = append(f.calls, fmt.Sprintf("user:%T", p))
	return f.user, nil
}
func (f *peerProfileFixture) MessagesGetFullChat(_ context.Context, id int64) (*tg.MessagesChatFull, error) {
	f.calls = append(f.calls, fmt.Sprintf("chat:%d", id))
	return f.basic, nil
}
func (f *peerProfileFixture) ChannelsGetFullChannel(_ context.Context, p tg.InputChannelClass) (*tg.MessagesChatFull, error) {
	ch := p.(*tg.InputChannel)
	f.calls = append(f.calls, fmt.Sprintf("channel:%d:%d", ch.ChannelID, ch.AccessHash))
	return f.group, nil
}

func TestPeerProfileKindsAndOnlyAuthoritativeFields(t *testing.T) {
	ctx := t.Context()
	yes := true
	p := store.Peer{Key: "user:3", Kind: store.KindUser, ID: 3, Contact: &yes}
	user := &tg.User{ID: 3, FirstName: "Fixture Bot", Bot: true}
	user.SetPhone("12025550101")
	f := &peerProfileFixture{user: &tg.UsersUserFull{Users: []tg.UserClass{&tg.UserEmpty{ID: 3}, user}, FullUser: tg.UserFull{ID: 3}}}
	info := tg.BotInfo{}
	info.SetUserID(3)
	info.SetDescription("Synthetic bot description")
	f.user.FullUser.SetBotInfo(info)
	if out, ok := fetchPeerProfile(ctx, f, p, 2); !ok || out.Kind != "bot" || out.About != info.Description || out.Phone != "" {
		t.Fatalf("wrong bot profile: %+v", out)
	}
	user.Contact = true
	info.SetUserID(99)
	f.user.FullUser.SetBotInfo(info)
	if out, ok := fetchPeerProfile(ctx, f, p, 2); !ok || out.About != "" || out.Phone != "" {
		t.Fatalf("another bot's information escaped: %+v", out)
	}
	user.Deleted = true
	if out, ok := fetchPeerProfile(ctx, f, p, 2); !ok || out != (PeerProfile{Peer: p.Key, Kind: "deleted", Live: true}) {
		t.Fatalf("deleted identity did not redact: %+v", out)
	}
	f.user.FullUser.ID = 4
	if out, ok := fetchPeerProfile(ctx, f, p, 2); ok || out.Live {
		t.Fatalf("wrong full user accepted: %+v", out)
	}
	f.user.FullUser.ID = 3
	f.user.Users = []tg.UserClass{&tg.UserEmpty{ID: 3}, &tg.User{ID: 3, Min: true, Deleted: true}}
	if out, ok := fetchPeerProfile(ctx, f, p, 2); ok || out.Live {
		t.Fatalf("empty or minimal user treated as known: %+v", out)
	}
	f.user.Users = []tg.UserClass{&tg.User{ID: 3, FirstName: "User", LastName: "3"}}
	if out, ok := fetchPeerProfile(ctx, f, p, 2); !ok || out.Name != "User 3" {
		t.Fatalf("fresh explicit profile name incorrectly suppressed: %+v", out)
	}

	f.basic = &tg.MessagesChatFull{FullChat: &tg.ChatFull{ID: 7, About: "Basic info"},
		Chats: []tg.ChatClass{&tg.Chat{ID: 7, Title: "Basic group", ParticipantsCount: 8}},
		Users: []tg.UserClass{&tg.User{ID: 21, FirstName: "unrelated private group member"}}}
	basic := store.Peer{Key: "chat:7", Kind: store.KindChat, ID: 7}
	if out, ok := fetchPeerProfile(ctx, f, basic, 2); !ok || out.Kind != "group" || out.MemberCount == nil ||
		*out.MemberCount != 8 || out.About != "Basic info" || out.OnlineCount != nil {
		t.Fatalf("wrong basic group profile: %+v", out)
	}
	meta := &tg.ChannelFull{ID: 7, About: "Community profile"}
	meta.SetOnlineCount(31)
	meta.SetExportedInvite(&tg.ChatInviteExported{Link: "private invite secret"})
	channel := &tg.Channel{ID: 7, Title: "Community", Broadcast: true, Username: "community"}
	f.group = &tg.MessagesChatFull{FullChat: meta, Chats: []tg.ChatClass{channel}}
	group := store.Peer{Key: "channel:7", Kind: store.KindChannel, ID: 7, AccessHash: 991}
	if out, ok := fetchPeerProfile(ctx, f, group, 2); !ok || out.Kind != "channel" || out.MemberCount != nil || out.OnlineCount != nil {
		t.Fatalf("inferred count or online status for channel: %+v", out)
	}
	meta.SetParticipantsCount(90)
	channel.Broadcast, channel.Megagroup = false, true
	out, ok := fetchPeerProfile(ctx, f, group, 2)
	if !ok || out.Kind != "supergroup" || out.MemberCount == nil || *out.MemberCount != 90 ||
		out.OnlineCount == nil || *out.OnlineCount != 31 || out.Username != "community" {
		t.Fatalf("wrong channel profile: %+v", out)
	}
	raw, _ := json.Marshal(out)
	if strings.Contains(string(raw), "private invite secret") || strings.Contains(string(raw), "991") {
		t.Fatalf("raw channel details serialized: %s", raw)
	}
	f.group.FullChat = &tg.ChatFull{ID: 7}
	if out, ok := fetchPeerProfile(ctx, f, group, 2); ok || out.Live {
		t.Fatalf("wrong namespace accepted: %+v", out)
	}
	if got := f.calls[len(f.calls)-1]; got != "channel:7:991" {
		t.Fatalf("wrong channel identity used: %s", got)
	}
}

func TestPeerProfileRejectsResponseAfterAccountRetires(t *testing.T) {
	m := dialogPageManager(t)
	m.self, m.state = &Self{ID: 2}, StateReady
	peer := store.Peer{Key: "user:17", Kind: store.KindUser, ID: 17}
	if err := m.st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	entry, release := make(chan struct{}), make(chan struct{})
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(ctx context.Context, _ bin.Encoder, out bin.Decoder) error {
				close(entry)
				select {
				case <-release:
					*out.(*tg.UsersUserFull) = tg.UsersUserFull{
						FullUser: tg.UserFull{ID: 17}, Users: []tg.UserClass{&tg.User{ID: 17, FirstName: "Old account data"}},
					}
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			}
		}),
	}})
	done := make(chan error, 1)
	go func() {
		_, err := m.ChatPeerProfile(t.Context(), peer.Key)
		done <- err
	}()
	<-entry
	m.mu.Lock()
	m.self, m.client, m.state = nil, nil, StateError
	m.mu.Unlock()
	close(release)
	if err := <-done; !errors.Is(err, ErrPeerProfileUnavailable) {
		t.Fatalf("retired profile information returned: %v", err)
	}
}

// The chat header draws the count from the peer row, so the freshest word on it
// has to land there: a channel whose dialog row never said how many people are
// subscribed gets the number the profile reports. A profile that does not say
// leaves the known count standing.
func TestPeerProfileRecordsTheCountTheHeaderShows(t *testing.T) {
	m := dialogPageManager(t)
	m.state, m.self = StateReady, &Self{ID: 2}
	peer := store.Peer{Key: "channel:7", Kind: store.KindChannel, ID: 7, AccessHash: 991, Title: "Community"}
	if err := m.st.UpsertPeer(peer); err != nil {
		t.Fatal(err)
	}
	channel := &tg.Channel{ID: 7, Title: "Community", Broadcast: true, Username: "community"}
	meta := &tg.ChannelFull{ID: 7}
	m.client = telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{
		telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
			return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
				if _, ok := in.(*tg.ChannelsGetFullChannelRequest); !ok {
					t.Fatalf("profile issued a different RPC: %T", in)
				}
				*out.(*tg.MessagesChatFull) = tg.MessagesChatFull{FullChat: meta, Chats: []tg.ChatClass{channel}}
				return nil
			}
		}),
	}})

	meta.SetParticipantsCount(50000)
	out, err := m.ChatPeerProfile(t.Context(), peer.Key)
	if err != nil || out.MemberCount == nil || *out.MemberCount != 50000 {
		t.Fatalf("profile did not report the count: %+v, %v", out, err)
	}
	stored, err := m.st.GetPeer(peer.Key)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Members != 50000 {
		t.Fatalf("header row members=%d want 50000", stored.Members)
	}

	// Telegram omitting the count is not a chat of nobody: the number already
	// known stays.
	meta = &tg.ChannelFull{ID: 7}
	out, err = m.ChatPeerProfile(t.Context(), peer.Key)
	if err != nil || out.MemberCount != nil {
		t.Fatalf("count invented from a silent profile: %+v, %v", out, err)
	}
	if stored, err = m.st.GetPeer(peer.Key); err != nil || stored.Members != 50000 {
		t.Fatalf("a silent profile cleared the count: %+v, %v", stored, err)
	}
}
