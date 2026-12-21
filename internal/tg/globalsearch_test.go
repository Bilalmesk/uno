package tg

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

// The search that asks Telegram is the only one that can answer "where was that
// message" for a chat this build has never opened, and it is the only one that
// can spend the account's rate limit. These tests hold the four things that
// keep it honest: it asks the call that covers channels, it draws what it was
// sent and nothing it was not, it says what it could not show, and a query that
// has been replaced never supplies rows.

type everywhereFixture struct {
	requests []*tg.MessagesSearchGlobalRequest
	page     tg.MessagesMessagesClass
	err      error
}

func (f *everywhereFixture) MessagesSearchGlobal(_ context.Context,
	req *tg.MessagesSearchGlobalRequest,
) (tg.MessagesMessagesClass, error) {
	f.requests = append(f.requests, req)
	if f.err != nil {
		return nil, f.err
	}
	return f.page, nil
}

func everywhereManager(t *testing.T) (*Manager, *store.Store) {
	t.Helper()
	st, err := store.Open(t.TempDir() + "/test.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return &Manager{st: st, hub: NewHub()}, st
}

func TestEverywhereSearchFindsAChannelPostNotJustAChat(t *testing.T) {
	m, st := everywhereManager(t)
	fixture := &everywhereFixture{page: &tg.MessagesMessagesSlice{
		Count: 3,
		Messages: []tg.MessageClass{
			// The case messages.search cannot answer: a post in a channel.
			&tg.Message{ID: 90, PeerID: &tg.PeerChannel{ChannelID: 700}, Date: 1700,
				Message: "the release notes", Post: true},
			// A group, with a sender worth naming.
			&tg.Message{ID: 40, PeerID: &tg.PeerChat{ChatID: 300}, FromID: &tg.PeerUser{UserID: 42},
				Date: 1600, Message: "see the notes",
				Entities: []tg.MessageEntityClass{&tg.MessageEntityBold{Offset: 0, Length: 3}}},
			// A person, and their name is the chat's title.
			&tg.Message{ID: 7, PeerID: &tg.PeerUser{UserID: 42}, Date: 1500,
				Message: "notes attached", Out: true},
		},
		Chats: []tg.ChatClass{
			&tg.Channel{ID: 700, Title: "Uno releases"},
			&tg.Chat{ID: 300, Title: "Build room"},
		},
		Users: []tg.UserClass{&tg.User{ID: 42, FirstName: "Ann", LastName: "Lee", Username: "ann"}},
	}}
	result, err := m.searchEverywhere(context.Background(), fixture, "notes", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(fixture.requests) != 1 {
		t.Fatalf("Telegram was asked %d times, want once", len(fixture.requests))
	}
	req := fixture.requests[0]
	if req.Q != "notes" || req.Limit != globalSearchLimit {
		t.Fatalf("the query was %+v", req)
	}
	// The filter and the offset are the two fields a zero would silently send:
	// Telegram wants constructors, and an unset filter is a decode error rather
	// than "everything".
	if _, ok := req.Filter.(*tg.InputMessagesFilterEmpty); !ok {
		t.Fatalf("the filter was %T, want the empty filter", req.Filter)
	}
	if _, ok := req.OffsetPeer.(*tg.InputPeerEmpty); !ok {
		t.Fatalf("the first page's offset peer was %T, want the empty peer", req.OffsetPeer)
	}
	if len(result.Hits) != 3 {
		t.Fatalf("hits = %+v, want the channel post, the group message and the person", result.Hits)
	}
	post, group, person := result.Hits[0], result.Hits[1], result.Hits[2]
	if post.PeerKey != "channel:700" || post.Title != "Uno releases" || post.MsgID != 90 ||
		post.Text != "the release notes" || post.TS != 1700 {
		t.Fatalf("a channel post = %+v", post)
	}
	if group.PeerKey != "chat:300" || group.Title != "Build room" || group.SenderKey != "user:42" {
		t.Fatalf("a group message = %+v", group)
	}
	// The formatting has to survive, or a row drawn from this looks like plain
	// text that lost its bold.
	var entities []map[string]any
	if err := json.Unmarshal([]byte(group.Entities), &entities); err != nil || len(entities) == 0 {
		t.Fatalf("entities = %q (%v), want the bold span", group.Entities, err)
	}
	if person.PeerKey != "user:42" || person.Title != "Ann Lee" || !person.Out {
		t.Fatalf("a message in a person's chat = %+v", person)
	}
	if result.Truncated {
		t.Fatal("a three-row answer was reported as a full page")
	}

	// A search is a read. The chats it named were sent with the answer, and
	// writing them would let a later path address a chat as if it were cached.
	for _, key := range []string{"channel:700", "chat:300", "user:42"} {
		if _, err := st.GetPeer(key); err == nil {
			t.Fatalf("the search cached %s", key)
		}
	}
}

func TestEverywhereSearchSaysWhatItCouldNotShow(t *testing.T) {
	m, _ := everywhereManager(t)
	fixture := &everywhereFixture{page: &tg.MessagesMessagesSlice{
		Count: 4,
		Messages: []tg.MessageClass{
			// A photo that matched on something other than text: drawing it
			// would be a blank row.
			&tg.Message{ID: 1, PeerID: &tg.PeerChannel{ChannelID: 700}, Date: 1200,
				Media: &tg.MessageMediaPhoto{}},
			// A peer this build cannot address: a row here would be a click
			// that cannot open anything.
			&tg.Message{ID: 2, PeerID: nil, Date: 1100, Message: "nowhere"},
			// The same message twice, as Telegram can send it.
			&tg.Message{ID: 3, PeerID: &tg.PeerChannel{ChannelID: 700}, Date: 1000, Message: "kept"},
			&tg.Message{ID: 3, PeerID: &tg.PeerChannel{ChannelID: 700}, Date: 1000, Message: "kept"},
		},
		Chats: []tg.ChatClass{&tg.Channel{ID: 700, Title: "Uno releases"}},
	}}
	result, err := m.searchEverywhere(context.Background(), fixture, "x", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Hits) != 1 || result.Hits[0].MsgID != 3 {
		t.Fatalf("hits = %+v, want the one row that can be drawn, once", result.Hits)
	}
	if result.Hidden != 2 {
		t.Fatalf("hidden = %d, want the photo and the unaddressable peer", result.Hidden)
	}
}

func TestEverywhereSearchCallsAFullPageAFullPage(t *testing.T) {
	m, _ := everywhereManager(t)
	page := make([]tg.MessageClass, 0, globalSearchLimit)
	for i := 0; i < globalSearchLimit; i++ {
		page = append(page, &tg.Message{ID: i + 1, PeerID: &tg.PeerChannel{ChannelID: 700},
			Date: 1000 - i, Message: "row"})
	}
	fixture := &everywhereFixture{page: &tg.MessagesMessagesSlice{
		Messages: page,
		Chats:    []tg.ChatClass{&tg.Channel{ID: 700, Title: "Uno releases"}},
	}}
	result, err := m.searchEverywhere(context.Background(), fixture, "row", nil)
	if err != nil {
		t.Fatal(err)
	}
	if !result.Truncated {
		t.Fatalf("a page of %d rows was not reported as truncated", len(result.Hits))
	}
	// A hidden row does not mean the list ended: the page was full because
	// Telegram sent a full page, not because the drawn rows filled it.
	if len(result.Hits) != globalSearchLimit {
		t.Fatalf("hits = %d", len(result.Hits))
	}
}

func TestEverywhereSearchStopsWhenTheQueryIsReplaced(t *testing.T) {
	m, _ := everywhereManager(t)
	fixture := &everywhereFixture{page: &tg.MessagesMessagesSlice{
		Messages: []tg.MessageClass{
			&tg.Message{ID: 1, PeerID: &tg.PeerChannel{ChannelID: 700}, Date: 1000, Message: "stale"},
		},
		Chats: []tg.ChatClass{&tg.Channel{ID: 700, Title: "Uno releases"}},
	}}
	result, err := m.searchEverywhere(context.Background(), fixture, "stale", func() bool { return false })
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("a replaced query returned %v, want context.Canceled", err)
	}
	if len(result.Hits) != 0 {
		t.Fatalf("a replaced query supplied %d rows", len(result.Hits))
	}
	if len(fixture.requests) != 0 {
		t.Fatalf("a replaced query still asked Telegram: %+v", fixture.requests)
	}
}

func TestEverywhereSearchAnswersAnEmptyQueryWithoutAskingTelegram(t *testing.T) {
	m, _ := everywhereManager(t)
	fixture := &everywhereFixture{}
	result, err := m.searchEverywhere(context.Background(), fixture, "   ", nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(fixture.requests) != 0 {
		t.Fatalf("an empty query asked Telegram: %+v", fixture.requests)
	}
	if result.Hits == nil || len(result.Hits) != 0 {
		t.Fatalf("hits = %#v, want an empty list rather than null", result.Hits)
	}
}

// A flood wait has to arrive as the typed wait the page turns into a
// countdown. Anything else and the reader gets a raw error and keeps typing,
// which is what lengthens the wait.
func TestEverywhereSearchTurnsAFloodWaitIntoAWait(t *testing.T) {
	m, _ := everywhereManager(t)
	fixture := &everywhereFixture{err: tgerr.New(420, "FLOOD_WAIT_9")}
	_, err := m.searchEverywhere(context.Background(), fixture, "x", nil)
	if err == nil {
		t.Fatal("a flood wait came back as success")
	}
	var wait *WaitError
	if !errors.As(humanError(err), &wait) || wait.D < 9*time.Second {
		t.Fatalf("a flood wait became %v, want the typed wait for 9s", err)
	}
}

// The page reads an array, so a search that matched nothing has to send one.
func TestEverywhereSearchSerialisesNoHitsAsAnEmptyArray(t *testing.T) {
	body, err := json.Marshal(GlobalSearch{Query: "nothing", Hits: []store.SearchHit{}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), `"hits":[]`) {
		t.Fatalf("an empty answer serialised as %s", body)
	}
}
