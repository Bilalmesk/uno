package server

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

// fakeJoinRequests is the whole manager surface these routes use: one listing and
// one decision, each answering with the error the test wants to see mapped.
type fakeJoinRequests struct {
	requests  []tg.JoinRequestInfo
	listErr   error
	decideErr error
	listCalls int
}

func (f *fakeJoinRequests) JoinRequests(context.Context, string, string) ([]tg.JoinRequestInfo, error) {
	f.listCalls++
	if f.listErr != nil {
		return nil, f.listErr
	}
	return f.requests, nil
}

func (f *fakeJoinRequests) DecideJoinRequest(context.Context, string, string, string, bool) error {
	return f.decideErr
}

// The two answers this route's contract consists of. Both are status mappings a
// user reads as a sentence, and both have been wrong before: offline used to be
// reported as the wrong account.
func TestJoinRequestsSaysWhatWentWrong(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	fake := &fakeJoinRequests{}
	s.joinReq = fake

	list := func() *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		s.Handler().ServeHTTP(r, httptest.NewRequest("GET", "/api/join-requests?peer=channel:4&account_id=1", nil))
		return r
	}

	// Offline is not an account problem, and the sentence has to say so in the
	// manager's own words rather than blaming the login.
	fake.listErr = tg.ErrMessageActionOffline
	offline := list()
	if offline.Code != 503 {
		t.Fatalf("an offline listing answered %d, want 503: %s", offline.Code, offline.Body)
	}
	if !strings.Contains(offline.Body.String(), tg.ErrMessageActionOffline.Error()) {
		t.Fatalf("an offline listing said %q, want the manager's own words", offline.Body)
	}
	if strings.Contains(offline.Body.String(), "not the one that asked") {
		t.Fatalf("an offline listing blamed the account: %s", offline.Body)
	}

	// A stale account is the opposite: the request belongs to a login that is no
	// longer the one signed in, and the account sentence is the right answer.
	fake.listErr = tg.ErrMessageActionStale
	stale := list()
	if stale.Code != 409 {
		t.Fatalf("a stale account answered %d, want 409: %s", stale.Code, stale.Body)
	}
	if !strings.Contains(stale.Body.String(), "This account is not the one that asked.") {
		t.Fatalf("a stale account said %q, want the account sentence", stale.Body)
	}

	// The listing that works: one person waiting, stored and returned.
	fake.listErr = nil
	fake.requests = []tg.JoinRequestInfo{{UserKey: "user:9", UserID: 9, Name: "Sara", RequestedAt: 1700000000}}
	ok := list()
	if ok.Code != 200 {
		t.Fatalf("a working listing answered %d: %s", ok.Code, ok.Body)
	}
	if !strings.Contains(ok.Body.String(), `"user:9"`) {
		t.Fatalf("the listing dropped the person waiting: %s", ok.Body)
	}
	if cached, err := st.ListJoinRequests("1", "channel:4"); err != nil || len(cached) != 1 {
		t.Fatalf("the listing cached %d rows (err %v), want 1", len(cached), err)
	}

	// The cached answer itself: the rows are already stored and the account is
	// offline. This is the path the fallback exists for, so the rows have to come
	// back marked cached rather than a 503.
	fake.listErr = tg.ErrMessageActionOffline
	cachedReply := list()
	if cachedReply.Code != 200 {
		t.Fatalf("an offline listing with a cache answered %d, want 200: %s", cachedReply.Code, cachedReply.Body)
	}
	if !strings.Contains(cachedReply.Body.String(), `"cached":true`) {
		t.Fatalf("the offline answer did not say it was cached: %s", cachedReply.Body)
	}
	if !strings.Contains(cachedReply.Body.String(), `"user:9"`) {
		t.Fatalf("the cached answer dropped the person waiting: %s", cachedReply.Body)
	}
}

// The decision route shares the mapping, and its offline answer must not read as
// a wrong account either.
func TestADecisionOfflineIsNotAWrongAccount(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	s := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	s.joinReq = &fakeJoinRequests{decideErr: tg.ErrMessageActionOffline}
	r := httptest.NewRecorder()
	body := `{"account_id":"1","peer":"channel:4","user":"user:9","approve":true}`
	s.Handler().ServeHTTP(r, httptest.NewRequest("POST", "/api/join-requests/decide", strings.NewReader(body)))
	if r.Code != 503 {
		t.Fatalf("an offline decision answered %d, want 503: %s", r.Code, r.Body)
	}
	if strings.Contains(r.Body.String(), "not the one that asked") {
		t.Fatalf("an offline decision blamed the account: %s", r.Body)
	}
}
