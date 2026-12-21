package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"uno/internal/store"
	"uno/internal/tg"
)

// The route's job is the status contract, not the search: the mapping from an
// error to a status is user-visible, and it is the part that goes wrong
// quietly. A flood wait answered as a plain failure made the page's countdown
// unreachable and let every keystroke lengthen the wait, so each outcome below
// is driven by a fake rather than assumed.

type everywhereFake struct {
	result tg.GlobalSearch
	err    error
	asked  []string
}

func (f *everywhereFake) SearchEverywhere(_ context.Context, query string) (tg.GlobalSearch, error) {
	f.asked = append(f.asked, query)
	if f.err != nil {
		return tg.GlobalSearch{}, f.err
	}
	return f.result, nil
}

func everywhereServer(fake *everywhereFake) *Server {
	return &Server{everywhere: fake}
}

func TestEverywhereSearchRouteAnswersWithRows(t *testing.T) {
	fake := &everywhereFake{result: tg.GlobalSearch{
		Query: "notes",
		Hits: []store.SearchHit{{
			Message: store.Message{PeerKey: "channel:700", MsgID: 90, TS: 1700, Text: "the release notes"},
			Title:   "Uno releases",
		}},
		Truncated: true,
	}}
	rec := httptest.NewRecorder()
	everywhereServer(fake).handleEverywhereSearch(rec,
		httptest.NewRequest(http.MethodGet, "/api/search/everywhere?q=notes", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Query     string            `json:"query"`
		Hits      []store.SearchHit `json:"hits"`
		Truncated bool              `json:"truncated"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(fake.asked) != 1 || fake.asked[0] != "notes" {
		t.Fatalf("the manager was asked %v", fake.asked)
	}
	if len(body.Hits) != 1 || body.Hits[0].PeerKey != "channel:700" || body.Hits[0].Title != "Uno releases" {
		t.Fatalf("hits = %+v", body.Hits)
	}
	if !body.Truncated {
		t.Fatal("a truncated page was reported as complete")
	}
}

// An empty query is an empty list, and it never reaches Telegram: the route is
// the only one that can spend the search rate limit.
func TestEverywhereSearchRouteNeverAsksForAnEmptyQuery(t *testing.T) {
	fake := &everywhereFake{}
	rec := httptest.NewRecorder()
	everywhereServer(fake).handleEverywhereSearch(rec,
		httptest.NewRequest(http.MethodGet, "/api/search/everywhere?q=%20%20", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if len(fake.asked) != 0 {
		t.Fatalf("an empty query reached the manager: %v", fake.asked)
	}
	if got := rec.Body.String(); got != "{\"query\":\"\",\"hits\":[]}\n" {
		t.Fatalf("body = %s, want an empty list rather than null", got)
	}
}

// The three search routes put other people's message text in a response, so
// none of them may be kept by a cache. writeJSON sets the header for every JSON
// answer, which is why this is a test rather than a line added to each handler:
// the guarantee is one writer's, and the check is that the routes go through it.
func TestSearchRoutesAreNeverCached(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	local := &Server{st: st}
	localRec := httptest.NewRecorder()
	local.handleSearch(localRec, httptest.NewRequest(http.MethodGet, "/api/search?q=amber", nil))
	if got := localRec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("the cached-message route sent Cache-Control %q", got)
	}
	remoteRec := httptest.NewRecorder()
	everywhereServer(&everywhereFake{result: tg.GlobalSearch{Query: "amber", Hits: []store.SearchHit{}}}).
		handleEverywhereSearch(remoteRec, httptest.NewRequest(http.MethodGet, "/api/search/everywhere?q=amber", nil))
	if got := remoteRec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("the message-search route sent Cache-Control %q", got)
	}
	emptyRec := httptest.NewRecorder()
	everywhereServer(&everywhereFake{}).
		handleEverywhereSearch(emptyRec, httptest.NewRequest(http.MethodGet, "/api/search/everywhere", nil))
	if got := emptyRec.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("the empty-query answer sent Cache-Control %q", got)
	}
}

func TestEverywhereSearchRouteAnswersAFloodWaitAsAWait(t *testing.T) {
	fake := &everywhereFake{err: &tg.WaitError{}}
	rec := httptest.NewRecorder()
	everywhereServer(fake).handleEverywhereSearch(rec,
		httptest.NewRequest(http.MethodGet, "/api/search/everywhere?q=notes", nil))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("a flood wait answered %d, want 429", rec.Code)
	}
}

func TestEverywhereSearchRouteNamesTheFailureInsteadOfForwardingIt(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		code string
	}{
		{"offline", tg.ErrPublicSearchOffline, "search_offline"},
		{"other", errors.New("dial tcp 149.154.167.51:443: i/o timeout"), "search_failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			everywhereServer(&everywhereFake{err: tc.err}).handleEverywhereSearch(rec,
				httptest.NewRequest(http.MethodGet, "/api/search/everywhere?q=notes", nil))
			if rec.Code != http.StatusBadGateway {
				t.Fatalf("status = %d, want 502", rec.Code)
			}
			var body map[string]string
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body["code"] != tc.code {
				t.Fatalf("code = %q, want %q", body["code"], tc.code)
			}
			if body["code"] == tc.err.Error() {
				t.Fatal("the transport's own words were forwarded to the page")
			}
		})
	}
}
