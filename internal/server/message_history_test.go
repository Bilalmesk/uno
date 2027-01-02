package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

type messageHistoryFixture struct {
	unread      func(context.Context, string, int) ([]store.Message, int, error)
	page        func(context.Context, string, int, int) (tg.MessagePage, error)
	history     func(context.Context, string, int, int) ([]store.Message, error)
	around      func(context.Context, string, int) ([]store.Message, error)
	after       func(context.Context, string, int, int) ([]store.Message, error)
	topicPage   func(context.Context, string, int, int, int) (tg.MessagePage, error)
	topicAround func(context.Context, string, int, int) ([]store.Message, error)
	topicUnread func(context.Context, string, int, int) ([]store.Message, int, error)
}

func (f messageHistoryFixture) HistoryPageInTopic(ctx context.Context, peer string, topic, before, limit int) (tg.MessagePage, error) {
	if f.topicPage == nil {
		return tg.MessagePage{}, errors.New("unexpected topic page request")
	}
	return f.topicPage(ctx, peer, topic, before, limit)
}

func (f messageHistoryFixture) HistoryAroundInTopic(ctx context.Context, peer string, topic, id int) ([]store.Message, error) {
	if f.topicAround == nil {
		return nil, errors.New("unexpected topic window request")
	}
	return f.topicAround(ctx, peer, topic, id)
}

func (f messageHistoryFixture) HistoryUnreadInTopic(ctx context.Context, peer string, topic, id int) ([]store.Message, int, error) {
	if f.topicUnread != nil {
		return f.topicUnread(ctx, peer, topic, id)
	}
	rows, err := f.HistoryAroundInTopic(ctx, peer, topic, id)
	return rows, 0, err
}

func (f messageHistoryFixture) Status() tg.Status { return tg.Status{State: tg.StateReady} }

func (f messageHistoryFixture) HistoryPage(ctx context.Context, peer string, before, limit int) (tg.MessagePage, error) {
	if f.page != nil {
		return f.page(ctx, peer, before, limit)
	}
	if f.history == nil {
		return tg.MessagePage{}, errors.New("unexpected normal history request")
	}
	msgs, err := f.history(ctx, peer, before, limit)
	return tg.MessagePage{Messages: msgs}, err
}

func (f messageHistoryFixture) HistoryAround(ctx context.Context, peer string, id int) ([]store.Message, error) {
	if f.around == nil {
		return nil, errors.New("unexpected exact history request")
	}
	return f.around(ctx, peer, id)
}

func (f messageHistoryFixture) HistoryUnread(ctx context.Context, peer string, id int) ([]store.Message, int, error) {
	if f.unread != nil {
		return f.unread(ctx, peer, id)
	}
	rows, err := f.HistoryAround(ctx, peer, id)
	return rows, 0, err
}

func (f messageHistoryFixture) HistoryAfter(ctx context.Context, peer string, after, limit int) ([]store.Message, error) {
	if f.after == nil {
		return nil, errors.New("unexpected after history request")
	}
	return f.after(ctx, peer, after, limit)
}

func fixtureMessageHistoryHandler(t *testing.T, initial []store.Message, source messageHistoryFixture) (*store.Store, http.Handler) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for _, msg := range initial {
		if err := st.UpsertMessage(msg); err != nil {
			t.Fatal(err)
		}
	}
	srv := New(config.Config{}, dir, st, nil, tg.NewHub(), nil)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/messages", func(w http.ResponseWriter, r *http.Request) {
		srv.serveMessages(w, r, source)
	})
	return st, mux
}

func TestCachedHistoryReturnsOnlyItsKnownSenders(t *testing.T) {
	const key = "chat:9"
	st, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: key, MsgID: 1, SenderKey: "user:1"},
		{PeerKey: key, MsgID: 2, SenderKey: "user:1"},
		{PeerKey: key, MsgID: 3, SenderKey: "user:2"},
		{PeerKey: key, MsgID: 4, SenderKey: "user:999"},
		{PeerKey: key, MsgID: 5},
	}, messageHistoryFixture{})
	for _, p := range []store.Peer{
		{Key: key, Kind: store.KindChat, ID: 9, Title: "Group"},
		{Key: "user:1", Kind: store.KindUser, ID: 1, Title: "One"},
		{Key: "user:2", Kind: store.KindUser, ID: 2, Title: "Two", Deleted: true},
		{Key: "user:3", Kind: store.KindUser, ID: 3, Title: "Unrelated"},
	} {
		if err := st.UpsertPeer(p); err != nil {
			t.Fatal(err)
		}
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key+"&cached=1", nil))
	var body struct {
		Messages []store.Message
		Peers    map[string]store.Peer
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK ||
		len(body.Messages) != 5 || len(body.Peers) != 3 || body.Peers[key].Title != "Group" ||
		body.Peers["user:1"].Title != "One" || !body.Peers["user:2"].Deleted {
		t.Fatalf("cached group identities: status %d, peers %+v, messages %d, error %v", w.Code, body.Peers, len(body.Messages), err)
	}
}

func TestFailedHistoryRefreshRereadsCacheAfterConfirmedDeletion(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
	}{{"temporary Telegram failure", context.DeadlineExceeded}, {"discarded stale reply", tg.ErrHistoryRefillStale}} {
		t.Run(tc.name, func(t *testing.T) {
			const peer = "channel:9"
			arrived, resume := make(chan struct{}), make(chan struct{})
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			st, handler := fixtureMessageHistoryHandler(t, []store.Message{
				{PeerKey: peer, MsgID: 5, Text: "synthetic timed fixture", AutoDelete: true},
				{PeerKey: peer, MsgID: 6, Text: "synthetic current cache"},
				{PeerKey: "channel:10", MsgID: 5, Text: "different chat fixture"},
			}, messageHistoryFixture{history: func(ctx context.Context, key string, before, limit int) ([]store.Message, error) {
				if key != peer || before != 7 || limit != 50 {
					return nil, errors.New("unexpected pagination scope")
				}
				close(arrived)
				select {
				case <-resume:
					return nil, tc.err
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}})
			req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/messages?peer=channel%3A9&before=7", nil)
			done := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, req)
				done <- w
			}()
			select {
			case <-arrived:
			case <-ctx.Done():
				t.Fatal("request never reached history")
			}
			if kept, err := st.MarkDeleted(peer, 5, 100); err != nil || kept {
				t.Fatalf("confirmed deletion was kept: %v, %v", kept, err)
			}
			close(resume)
			var w *httptest.ResponseRecorder
			select {
			case w = <-done:
			case <-ctx.Done():
				t.Fatal("request never finished")
			}
			var body struct {
				Messages      []store.Message
				RefreshFailed bool `json:"refresh_failed"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != http.StatusOK || !body.RefreshFailed || len(body.Messages) != 1 ||
				body.Messages[0].PeerKey != peer || body.Messages[0].MsgID != 6 || strings.Contains(w.Body.String(), "synthetic timed fixture") {
				t.Fatalf("fallback did not expose only current incomplete cache; status %d, rows %d", w.Code, len(body.Messages))
			}
		})
	}
}

func TestVerifiedExactHistoryInterruptionIsRetryableWithoutShowingCache(t *testing.T) {
	const peer = "channel:9"
	var calls []int
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: peer, MsgID: 316, Text: "unverified saved copy"},
	}, messageHistoryFixture{around: func(_ context.Context, key string, anchor int) ([]store.Message, error) {
		if key != peer || anchor != 316 {
			return nil, errors.New("unexpected exact link scope")
		}
		calls = append(calls, anchor)
		switch len(calls) {
		case 1:
			return nil, tg.ErrHistoryRefillStale
		case 2:
			return []store.Message{{PeerKey: peer, MsgID: anchor, Text: "verified fresh copy"}}, nil
		default:
			return nil, nil // a genuine live miss, not a changed snapshot
		}
	}})
	path := "/api/messages?peer=channel%3A9&around=316&linked=1&verify_access=1"
	request := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		return w
	}
	w := request()
	var temporary map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &temporary); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusServiceUnavailable || w.Header().Get("Cache-Control") != "no-store" ||
		string(temporary["code"]) != `"history_refill_stale"` || len(temporary) != 2 ||
		strings.Contains(w.Body.String(), "unverified saved copy") {
		t.Fatalf("interrupted exact fetch was not a body-free retryable response: status %d", w.Code)
	}
	if w := request(); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "verified fresh copy") ||
		strings.Contains(w.Body.String(), "unverified saved copy") {
		t.Fatalf("explicit same-scope exact retry did not return the verified post: status %d", w.Code)
	}
	if w := request(); w.Code != http.StatusNotFound || strings.Contains(w.Body.String(), "unverified saved copy") {
		t.Fatalf("genuine live miss replaced or exposed cached content: status %d", w.Code)
	}
	if !reflect.DeepEqual(calls, []int{316, 316, 316}) {
		t.Fatalf("history verify calls %v", calls)
	}
}

func TestVerifiedLatestChannelRefusalDoesNotExposeCachedRows(t *testing.T) {
	const peer = "channel:9"
	var reads int
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: peer, MsgID: 316, Text: "saved but not currently authorized"},
	}, messageHistoryFixture{history: func(_ context.Context, key string, before, limit int) ([]store.Message, error) {
		reads++
		if key != peer || before != 0 || limit != 50 {
			t.Fatalf("wrong live preview request: %s %d %d", key, before, limit)
		}
		return nil, errors.New("Telegram refused the synthetic channel preview")
	}})
	path := "/api/messages?peer=channel%3A9&verify_access=1"
	for _, tc := range []struct {
		suffix string
		status int
	}{{"&cached=1", http.StatusServiceUnavailable}, {"", http.StatusBadGateway}} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path+tc.suffix, nil))
		if w.Code != tc.status || strings.Contains(w.Body.String(), "not currently authorized") {
			t.Fatalf("unverified preview: %d %s", w.Code, w.Body.String())
		}
	}
	if reads != 1 {
		t.Fatalf("wanted one live read and no cached preview: %d", reads)
	}
}

// Walking down from a jump: ?after=<id> serves the next newest page, refreshes
// it from Telegram when ready, and never mixes it with the before= path.
func TestMessagesAfterServesNewerPageFromTelegram(t *testing.T) {
	const peer = "user:9"
	var gotAfter, gotLimit int
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: peer, MsgID: 20, Text: "cached newer"},
	}, messageHistoryFixture{after: func(_ context.Context, key string, after, limit int) ([]store.Message, error) {
		if key != peer {
			return nil, errors.New("wrong after scope")
		}
		gotAfter, gotLimit = after, limit
		return []store.Message{{PeerKey: peer, MsgID: 20, Text: "cached newer"}}, nil
	}})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&after=15", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "cached newer") {
		t.Fatalf("after page: status %d body %s", w.Code, w.Body.String())
	}
	if gotAfter != 15 || gotLimit != 50 {
		t.Fatalf("after request: after=%d limit=%d", gotAfter, gotLimit)
	}
	bad := httptest.NewRecorder()
	handler.ServeHTTP(bad, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&after=0", nil))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("after=0 must be refused: %d", bad.Code)
	}
}

func TestHistoryCursorIsReportedOnlyForSuccessfulLiveHistory(t *testing.T) {
	const key = "user:9"
	var calls []int
	_, router := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: key, MsgID: 7, Text: "synthetic cached row"},
	}, messageHistoryFixture{page: func(_ context.Context, peer string, before, limit int) (tg.MessagePage, error) {
		if peer != key || limit != 50 {
			t.Fatalf("wrong live history peer/limit: %s %d", peer, limit)
		}
		calls = append(calls, before)
		if before == 50 {
			return tg.MessagePage{}, errors.New("synthetic temporary history failure")
		}
		if before == 0 {
			return tg.MessagePage{NextBefore: 50}, nil // placeholder-only live reply
		}
		return tg.MessagePage{}, nil
	}})
	request := func(query string) map[string]json.RawMessage {
		t.Helper()
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer=user%3A9"+query, nil))
		var body map[string]json.RawMessage
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil {
			t.Fatalf("history HTTP %d: %s", w.Code, w.Body.String())
		}
		return body
	}
	if body := request("&cached=1"); body["next_before"] != nil {
		t.Fatal("a cache preview asserted a live cursor")
	}
	if body := request(""); string(body["next_before"]) != "50" {
		t.Fatal("empty visible live page did not keep its positive cursor")
	}
	if body := request("&before=50"); body["next_before"] != nil || string(body["refresh_failed"]) != "true" {
		t.Fatal("a failed live refresh asserted a terminal or positive cursor")
	}
	if body := request("&before=49"); string(body["next_before"]) != "0" {
		t.Fatal("a genuine live terminal page lost its explicit end")
	}
	if !reflect.DeepEqual(calls, []int{0, 50, 49}) {
		t.Fatalf("unexpected history requests %v", calls)
	}
}

func TestHistoryResponseDistinguishesUnknownAndConfirmedZero(t *testing.T) {
	const key = "chat:19"
	st, handler := fixtureMessageHistoryHandler(t, []store.Message{{PeerKey: key, MsgID: 1, SenderKey: "user:1"}}, messageHistoryFixture{})
	check := func(want bool) {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key+"&cached=1", nil))
		var body struct {
			ReadInbox int   `json:"read_inbox"`
			Known     *bool `json:"read_inbox_known"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK || body.ReadInbox != 0 || body.Known == nil || *body.Known != want {
			t.Fatalf("floor provenance: status=%d body=%s error=%v", w.Code, w.Body.String(), err)
		}
	}
	check(false)
	if err := st.TouchDialog(key, 1, 1, 1); err != nil {
		t.Fatal(err)
	}
	check(false)
	if err := st.UpsertDialog(store.Dialog{PeerKey: key, TopMessage: 1, ReadInbox: 0, Unread: 1}); err != nil {
		t.Fatal(err)
	}
	check(true)
}

// A topic's page is asked for with the topic, and the page is that topic's own
// messages. The cached rows under this peer belong to every topic of the forum
// at once, so serving them is the mixing the topic route exists to prevent.
func TestATopicPageAsksForItsTopicAndNeverServesTheChatCache(t *testing.T) {
	const key = "channel:9"
	const topic = 42
	asked := 0
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: key, MsgID: 900, SenderKey: "user:1", Text: "cached from another topic"},
	}, messageHistoryFixture{
		topicPage: func(_ context.Context, peer string, gotTopic, before, limit int) (tg.MessagePage, error) {
			asked++
			if peer != key || gotTopic != topic {
				t.Fatalf("asked %q topic %d; want %q topic %d", peer, gotTopic, key, topic)
			}
			return tg.MessagePage{
				Messages:   []store.Message{{PeerKey: key, MsgID: 901, SenderKey: "user:1", Text: "in this topic"}},
				NextBefore: 901,
			}, nil
		},
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key+"&topic=42", nil))
	var body struct {
		Messages   []store.Message `json:"messages"`
		NextBefore *int            `json:"next_before"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || asked != 1 {
		t.Fatalf("status %d, asked %d: %s", w.Code, asked, w.Body.String())
	}
	if len(body.Messages) != 1 || body.Messages[0].MsgID != 901 || body.Messages[0].Text != "in this topic" {
		t.Fatalf("page = %+v; want only the topic's own message", body.Messages)
	}
	if body.NextBefore == nil || *body.NextBefore != 901 {
		t.Fatalf("next_before = %v; want the topic page's cursor 901", body.NextBefore)
	}
}

// A topic page Telegram could not answer is not answered from the cache: a
// cached page here would show the forum's other conversations as this one.
func TestATopicPageNeverFallsBackToTheChatCache(t *testing.T) {
	const key = "channel:9"
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: key, MsgID: 900, SenderKey: "user:1", Text: "cached from another topic"},
	}, messageHistoryFixture{
		topicPage: func(context.Context, string, int, int, int) (tg.MessagePage, error) {
			return tg.MessagePage{}, errors.New("DUMMY_UPSTREAM_FAILURE")
		},
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key+"&topic=42", nil))
	if w.Code != http.StatusBadGateway || strings.Contains(w.Body.String(), "cached from another topic") {
		t.Fatalf("status %d body=%s; want a refusal, not the chat cache", w.Code, w.Body.String())
	}
}

// The cache cannot say which topic a row belongs to, so a cached read is not a
// smaller topic page - it is a different conversation.
func TestATopicPageRefusesACachedRead(t *testing.T) {
	const key = "channel:9"
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: key, MsgID: 900, SenderKey: "user:1", Text: "cached from another topic"},
	}, messageHistoryFixture{})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key+"&topic=42&cached=1", nil))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "topic_needs_live") {
		t.Fatalf("status %d body=%s; want the cached read refused", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "cached from another topic") {
		t.Fatalf("a refused cached read still answered with the chat cache: %s", w.Body.String())
	}
}

// Landing on a topic's first unread is a topic jump: it asks for the window
// inside the topic, and the anchor it lands on comes back to the window.
func TestATopicJumpAsksForTheTopicWindow(t *testing.T) {
	const key = "channel:9"
	const topic = 42
	asked := 0
	_, handler := fixtureMessageHistoryHandler(t, nil, messageHistoryFixture{
		topicUnread: func(_ context.Context, peer string, gotTopic, id int) ([]store.Message, int, error) {
			asked++
			if peer != key || gotTopic != topic || id != 900 {
				t.Fatalf("asked %q topic %d id %d; want %q topic %d id 900", peer, gotTopic, id, key, topic)
			}
			return []store.Message{{PeerKey: key, MsgID: 901, SenderKey: "user:1", Text: "first unread in this topic"}}, 901, nil
		},
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key+"&topic=42&around=900&refill=1", nil))
	var body struct {
		Messages     []store.Message `json:"messages"`
		UnreadAnchor int             `json:"unread_anchor"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusOK || asked != 1 {
		t.Fatalf("status %d, asked %d: %s", w.Code, asked, w.Body.String())
	}
	if body.UnreadAnchor != 901 || len(body.Messages) != 1 || body.Messages[0].MsgID != 901 {
		t.Fatalf("jump = %+v anchor %d; want the topic's first unread", body.Messages, body.UnreadAnchor)
	}
}

func TestHistoryAfterFailureRereadsCacheAfterDelete(t *testing.T) {
	const peer = "channel:9"
	var db *store.Store
	st, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: peer, MsgID: 5, Text: "expired", AutoDelete: true},
		{PeerKey: peer, MsgID: 6, Text: "current"},
	}, messageHistoryFixture{after: func(_ context.Context, key string, after, limit int) ([]store.Message, error) {
		if kept, err := db.MarkDeleted(peer, 5, 100); err != nil || kept {
			t.Fatalf("delete %t %v", kept, err)
		}
		return nil, tg.ErrHistoryRefillStale
	}})
	db = st
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer=channel%3A9&after=4", nil))
	var body struct {
		Messages      []store.Message
		RefreshFailed bool   `json:"refresh_failed"`
		Reason        string `json:"refresh_reason"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil || !body.RefreshFailed ||
		body.Reason != "retired" || len(body.Messages) != 1 || body.Messages[0].MsgID != 6 || strings.Contains(w.Body.String(), "expired") {
		t.Fatalf("stale after response %d: %s", w.Code, w.Body.String())
	}
}
