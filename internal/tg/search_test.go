package tg

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// The public directory is the one search that leaves this machine, and it is
// the one that can spend the account's rate limit or suggest a chat the account
// is not in. These tests hold the three things that keeps honest: the two
// groups stay apart, a search writes nothing, and an exact username is answered
// by a lookup rather than by the list.

type publicSearchFixture struct {
	searches []*tg.ContactsSearchRequest
	resolved []string
	found    *tg.ContactsFound
	exact    *tg.ContactsResolvedPeer
	err      error
}

func (f *publicSearchFixture) ContactsSearch(_ context.Context, req *tg.ContactsSearchRequest) (*tg.ContactsFound, error) {
	f.searches = append(f.searches, req)
	if f.err != nil {
		return nil, f.err
	}
	return f.found, nil
}

func (f *publicSearchFixture) ContactsResolveUsername(_ context.Context, req *tg.ContactsResolveUsernameRequest) (*tg.ContactsResolvedPeer, error) {
	f.resolved = append(f.resolved, req.Username)
	if f.err != nil {
		return nil, f.err
	}
	return f.exact, nil
}

func publicSearchManager(t *testing.T) (*Manager, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}, st
}

func TestPublicSearchKeepsHisChatsApartFromTheDirectory(t *testing.T) {
	m, st := publicSearchManager(t)
	if err := st.UpsertDialog(store.Dialog{PeerKey: "channel:700", TopMessage: 5, OrderTS: 100}); err != nil {
		t.Fatal(err)
	}
	fixture := &publicSearchFixture{found: &tg.ContactsFound{
		Chats: []tg.ChatClass{
			// Already in his chat list: it must not be offered as something to
			// join, and its membership must come from the cached list.
			&tg.Channel{ID: 700, Title: "Mine", Username: "mine_news", ParticipantsCount: 12},
			// A public channel he is not in: joinable, and nothing was joined
			// to find that out.
			&tg.Channel{ID: 900, Title: "Theirs", Username: "theirs_news", Left: true, ParticipantsCount: 1234},
			// Telegram can list the same peer twice; it must land once.
			&tg.Channel{ID: 900, Title: "Theirs", Username: "theirs_news", Left: true},
			// No username and not in his chats: nothing to open, so it is
			// counted rather than drawn as a dead row.
			&tg.Channel{ID: 901, Title: "NoName"},
		},
		Users: []tg.UserClass{&tg.User{ID: 42, FirstName: "Ann", Username: "ann"}},
	}}
	result, err := m.searchPublic(context.Background(), fixture, "news channel", nil)
	if err != nil {
		t.Fatal(err)
	}
	// The flags narrow the answer; asking for broadcasts and bots only is how a
	// person's name stopped matching. The query is sent with neither set.
	if len(fixture.searches) != 1 || fixture.searches[0].Q != "news channel" ||
		fixture.searches[0].Limit != publicSearchLimit || fixture.searches[0].Broadcasts || fixture.searches[0].Bots {
		t.Fatalf("the directory query was %+v", fixture.searches)
	}
	if len(fixture.resolved) != 0 {
		t.Fatalf("a name with a space was resolved as a username: %v", fixture.resolved)
	}
	if result.Exact != nil {
		t.Fatalf("a name search answered with an exact username: %+v", result.Exact)
	}
	if len(result.Results) != 3 {
		t.Fatalf("results = %+v, want his channel, the public one and the person", result.Results)
	}
	mine, theirs, ann := result.Results[0], result.Results[1], result.Results[2]
	if mine.ID != 700 || !mine.InChats || mine.Joinable {
		t.Fatalf("a chat already in his list = %+v", mine)
	}
	if theirs.ID != 900 || theirs.InChats || !theirs.Joinable || theirs.Members != 1234 {
		t.Fatalf("a public channel he is not in = %+v", theirs)
	}
	if ann.Kind != "user" || ann.Username != "ann" || ann.Title != "Ann" || ann.Joinable {
		t.Fatalf("a person from the directory = %+v", ann)
	}
	if result.Hidden != 1 {
		t.Fatalf("hidden = %d, want the one match with no public username", result.Hidden)
	}

	// A search is a read. Nothing it saw may be cached: a peer row for a chat he
	// is not in would let a later path address it as if it were his.
	if _, err := st.GetPeer("channel:900"); err == nil {
		t.Fatal("the search cached a channel the account is not in")
	}
	dialogs, err := st.Dialogs()
	if err != nil || len(dialogs) != 1 || dialogs[0].PeerKey != "channel:700" {
		t.Fatalf("the search changed the chat list: %+v, %v", dialogs, err)
	}
}

func TestPublicSearchRefusesAnAnswerForARetiredSession(t *testing.T) {
	// The page can be closed, the account switched or the connection replaced
	// while a directory query is in flight. The answer then belongs to a
	// session nobody is looking at, and handing it back would let a stale reply
	// draw rows under a new session. The guard is the `current` callback, and
	// until now every test passed nil for it - deleting the check changed
	// nothing any test could see.
	m, _ := publicSearchManager(t)
	fixture := &publicSearchFixture{found: &tg.ContactsFound{
		Chats: []tg.ChatClass{&tg.Channel{ID: 900, Title: "Theirs", Username: "theirs_news"}},
	}}
	// A query with a space is not a username, so the resolve branch is skipped
	// and the only guard that can refuse this answer is the one after the
	// directory read - the one that had no test.
	_, err := m.searchPublic(context.Background(), fixture, "news channel", func() bool { return false })
	if !errors.Is(err, errStaleLinkRead) {
		t.Fatalf("an answer for a retired session came back as %v, want errStaleLinkRead", err)
	}
	// And the same fixture with a live session is the control: the guard is
	// what refused it, not something else in the path.
	live := &publicSearchFixture{found: &tg.ContactsFound{
		Chats: []tg.ChatClass{&tg.Channel{ID: 900, Title: "Theirs", Username: "theirs_news"}},
	}}
	if _, err := m.searchPublic(context.Background(), live, "news channel", func() bool { return true }); err != nil {
		t.Fatalf("a live session was refused: %v", err)
	}
}

func TestPublicSearchSaysWhenTheListWasCut(t *testing.T) {
	// contacts.search has no offset and no total, so a page that fills is the
	// only evidence that more exist. A count printed as if it were the whole
	// directory is a wrong answer that looks right, so the flag has to be set
	// from what Telegram sent, not from what survived deduplication.
	m, _ := publicSearchManager(t)
	full := &publicSearchFixture{found: &tg.ContactsFound{}}
	for i := 0; i < publicSearchLimit; i++ {
		full.found.Chats = append(full.found.Chats, &tg.Channel{ID: int64(1000 + i), Title: "c", Username: "c" + string(rune('a'+i))})
	}
	cut, err := m.searchPublic(context.Background(), full, "news", nil)
	if err != nil {
		t.Fatal(err)
	}
	if !cut.Truncated {
		t.Fatalf("a full page of %d results did not say it was cut: %+v", publicSearchLimit, cut)
	}

	part := &publicSearchFixture{found: &tg.ContactsFound{
		Chats: []tg.ChatClass{&tg.Channel{ID: 900, Title: "Theirs", Username: "theirs_news"}},
	}}
	whole, err := m.searchPublic(context.Background(), part, "theirs", nil)
	if err != nil {
		t.Fatal(err)
	}
	if whole.Truncated {
		t.Fatalf("a short answer claimed to be cut: %+v", whole)
	}

	// A match with no public username is counted in Hidden and the page says so
	// in its own words. It is not a cut: calling it "the first N" would claim a
	// page that was never full.
	hidden := &publicSearchFixture{found: &tg.ContactsFound{
		Chats: []tg.ChatClass{&tg.Channel{ID: 901, Title: "NoName"}},
	}}
	some, err := m.searchPublic(context.Background(), hidden, "noname", nil)
	if err != nil {
		t.Fatal(err)
	}
	if some.Truncated || some.Hidden != 1 {
		t.Fatalf("a hidden match was reported as a cut page: %+v", some)
	}
}

func TestPublicSearchAnswersAUsernameWithALookup(t *testing.T) {
	m, _ := publicSearchManager(t)
	channel := &tg.Channel{ID: 900, Title: "Theirs", Username: "theirs_news", Left: true}
	fixture := &publicSearchFixture{
		exact: &tg.ContactsResolvedPeer{
			Peer:  &tg.PeerChannel{ChannelID: 900},
			Chats: []tg.ChatClass{channel},
		},
		found: &tg.ContactsFound{Chats: []tg.ChatClass{channel}},
	}
	result, err := m.searchPublic(context.Background(), fixture, "@theirs_news", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(fixture.resolved) != 1 || fixture.resolved[0] != "theirs_news" {
		t.Fatalf("resolved %v, want the username without its @", fixture.resolved)
	}
	if len(fixture.searches) != 1 || fixture.searches[0].Q != "theirs_news" {
		t.Fatalf("the name search was %+v", fixture.searches)
	}
	if result.Exact == nil || result.Exact.ID != 900 || !result.Exact.Joinable {
		t.Fatalf("exact = %+v", result.Exact)
	}
	if len(result.Results) != 0 {
		t.Fatalf("the exact channel was listed twice: %+v", result.Results)
	}
}

// An answer that matched nothing has to serialise as an empty list, not as null:
// the page reads the array, and null is not an array. This is the shape the
// integrated patch got wrong, so the test reads the JSON rather than the struct.
func TestPublicSearchSerialisesAnEmptyList(t *testing.T) {
	m, _ := publicSearchManager(t)
	fixture := &publicSearchFixture{found: &tg.ContactsFound{}}
	result, err := m.searchPublic(context.Background(), fixture, "nothing at all", nil)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"results":[]`) {
		t.Fatalf("an empty answer serialised as %s", raw)
	}
}

func TestPublicSearchReportsAFloodWaitWithItsNumber(t *testing.T) {
	m, _ := publicSearchManager(t)
	fixture := &publicSearchFixture{err: tgerr.New(420, "FLOOD_WAIT_7")}
	_, err := m.searchPublic(context.Background(), fixture, "news channel", nil)
	if err == nil {
		t.Fatal("a flood wait was swallowed")
	}
	var wait *WaitError
	if !errors.As(humanError(err), &wait) || wait.D.Seconds() != 7 {
		t.Fatalf("the flood wait became %v, want a wait of seven seconds", humanError(err))
	}
}

func TestPublicSearchOnlyResolvesSomethingThatCouldBeAUsername(t *testing.T) {
	for _, tc := range []struct {
		query string
		want  bool
	}{
		{"durov", true},
		{"du_rov1", true},
		{"abc", false},    // too short to be a username
		{"du rov", false}, // a name, not a username
		{"du-rov", false}, // a hyphen is not allowed
		{"1durov", false}, // a username cannot start with a digit
		{"durovdurovdurovdurovdurovdurovdurovd", false}, // 33 characters
	} {
		if got := usernameLike(tc.query); got != tc.want {
			t.Errorf("usernameLike(%q) = %v, want %v", tc.query, got, tc.want)
		}
	}
	for _, tc := range []struct{ query, want string }{
		{"@durov", "durov"},
		{"  durov  ", "durov"},
		{"https://t.me/durov/12", "durov"},
		{"t.me/s/durov", "durov"},
		{"durov", "durov"},
	} {
		if got := searchName(tc.query); got != tc.want {
			t.Errorf("searchName(%q) = %q, want %q", tc.query, got, tc.want)
		}
	}
}
