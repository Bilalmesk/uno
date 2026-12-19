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
	requests            []tg.JoinRequestInfo
	listErr             error
	decideErr           error
	listCalls           int
	decideCalls         int
	lastApproval        bool
	beforeReturningList func()
	stillCurrent        func() bool
}

func (f *fakeJoinRequests) JoinRequests(context.Context, string, string) ([]tg.JoinRequestInfo, func() bool, error) {
	f.listCalls++
	if f.beforeReturningList != nil {
		f.beforeReturningList()
	}
	if f.listErr != nil {
		return nil, nil, f.listErr
	}
	return f.requests, f.stillCurrent, nil
}

func (f *fakeJoinRequests) DecideJoinRequest(_ context.Context, _, _, _, _ string, approve bool) error {
	f.decideCalls++
	f.lastApproval = approve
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
	fake := &fakeJoinRequests{stillCurrent: func() bool { return true }}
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

	// A successful listing returns live data without persisting any of it.
	if err := st.ReplaceJoinRequests("1", "channel:4", []store.JoinRequestRow{{UserKey: "user:8", UserID: 8, Name: "Earlier applicant"}}); err != nil {
		t.Fatal(err)
	}
	fake.listErr = nil
	fake.requests = []tg.JoinRequestInfo{{UserKey: "user:9", UserID: 9, Name: "Sara", RequestedAt: 1700000000}}
	ok := list()
	if ok.Code != 200 {
		t.Fatalf("a working listing answered %d: %s", ok.Code, ok.Body)
	}
	if !strings.Contains(ok.Body.String(), `"user:9"`) {
		t.Fatalf("the listing dropped the person waiting: %s", ok.Body)
	}
	if cached, err := st.ListJoinRequests("1", "channel:4"); err != nil || len(cached) != 1 || cached[0].UserKey != "user:8" {
		t.Fatalf("live listing unexpectedly persisted applicant data or changed the old rows: %v", err)
	}
	if ok.Header().Get("Cache-Control") != "no-store" || strings.Contains(ok.Body.String(), "Earlier applicant") {
		t.Fatal("a live list must not be cached or include legacy entries")
	}

	// Old cached rows do not confer current visibility. A failed live read
	// must neither disclose the old rows nor replace the last complete list.
	for _, tc := range []struct {
		err  error
		code int
	}{
		{tg.ErrMessageActionOffline, 503},
		{tg.ErrJoinRequestsUnavailable, 404},
		{tg.ErrJoinRequestsNotAdmin, 403},
	} {
		fake.listErr = tc.err
		got := list()
		if got.Code != tc.code || strings.Contains(got.Body.String(), "user:9") ||
			strings.Contains(got.Body.String(), "Sara") || strings.Contains(got.Body.String(), "Earlier applicant") {
			t.Errorf("unverified listing returned status %d, want %d without applicant data", got.Code, tc.code)
		}
		if rows, err := st.ListJoinRequests("1", "channel:4"); err != nil || len(rows) != 1 || rows[0].UserKey != "user:8" {
			t.Errorf("failed live read replaced the last complete list: %v", err)
		}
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
	body := `{"account_id":"1","peer":"channel:4","user":"user:9","revision":"selection","approve":true}`
	s.Handler().ServeHTTP(r, httptest.NewRequest("POST", "/api/join-requests/decide", strings.NewReader(body)))
	if r.Code != 503 {
		t.Fatalf("an offline decision answered %d, want 503: %s", r.Code, r.Body)
	}
	if strings.Contains(r.Body.String(), "not the one that asked") {
		t.Fatalf("an offline decision blamed the account: %s", r.Body)
	}
}

func TestJoinRequestDecisionRequiresAnExplicitUniqueChoice(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	server := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	fake := &fakeJoinRequests{}
	server.joinReq = fake
	decide := func(fields string) int {
		r := httptest.NewRecorder()
		body := `{"account_id":"1","peer":"channel:4","user":"user:9","revision":"selection"` + fields + `}`
		server.Handler().ServeHTTP(r, httptest.NewRequest("POST", "/api/join-requests/decide", strings.NewReader(body)))
		return r.Code
	}
	for _, tc := range []struct{ name, fields string }{
		{"not selected", ""},
		{"duplicate revision", `,"revision":"other","approve":true`},
		{"unexpected field", `,"extra":1,"approve":true`},
		{"selection cleared", `,"approve":null`},
		{"contradictory draft", `,"approve":true,"approve":false`},
		{"not a boolean", `,"approve":"false"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := fake.decideCalls
			if code := decide(tc.fields); code != 400 || fake.decideCalls != before {
				t.Errorf("unconfirmed form reached the decision manager: status=%d calls=%d", code, fake.decideCalls-before)
			}
		})
	}
	for _, approval := range []bool{true, false} {
		before := fake.decideCalls
		fields := `,"approve":false`
		if approval {
			fields = `,"approve":true`
		}
		if code := decide(fields); code != 200 || fake.decideCalls != before+1 || fake.lastApproval != approval {
			t.Errorf("explicit selection was not delivered as chosen: approval=%t status=%d", approval, code)
		}
	}
}

func TestJoinRequestDecisionWithoutRevisionIsRejected(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	server := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	p := httptest.NewRecorder()
	body := `{"account_id":"1","peer":"channel:4","user":"user:9","approve":true}`
	server.Handler().ServeHTTP(p, httptest.NewRequest("POST", "/api/join-requests/decide", strings.NewReader(body)))
	if p.Code != 400 || !strings.Contains(p.Body.String(), "review revision") ||
		strings.Contains(p.Body.String(), `"ok":true`) {
		t.Errorf("unverified decision should clearly say it was not sent (status %d)", p.Code)
	}
}

func TestCancelledJoinRequestListDoesNotPublishOrReplace(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.ReplaceJoinRequests("1", "channel:4", []store.JoinRequestRow{{UserKey: "user:9", UserID: 9}}); err != nil {
		t.Fatal(err)
	}
	hub := tg.NewHub()
	server := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	server.joinReq = &fakeJoinRequests{
		beforeReturningList: cancel,
		stillCurrent:        func() bool { return true },
		requests:            []tg.JoinRequestInfo{{UserKey: "user:10", UserID: 10, Name: "Synthetic applicant"}},
	}
	p := httptest.NewRecorder()
	server.Handler().ServeHTTP(p, httptest.NewRequest("GET", "/api/join-requests?peer=channel:4&account_id=1", nil).WithContext(ctx))
	rows, err := st.ListJoinRequests("1", "channel:4")
	if p.Code == 200 || strings.Contains(p.Body.String(), "Synthetic applicant") || err != nil ||
		len(rows) != 1 || rows[0].UserKey != "user:9" {
		t.Error("cancelled live listing must not publish data or replace the last complete list")
	}
}

func TestRetiredJoinRequestResultDoesNotPublish(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	server := New(config.Config{}, dir, st, tg.New(dir, config.Config{}, st, hub), hub, nil)
	for _, test := range []struct {
		name         string
		stillCurrent func() bool
	}{
		{"same profile starts a new authenticated session", func() bool { return false }},
		{"result has no verified session", nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			server.joinReq = &fakeJoinRequests{
				stillCurrent: test.stillCurrent,
				requests:     []tg.JoinRequestInfo{{UserKey: "user:9", UserID: 9, Name: "Synthetic applicant"}},
			}
			rec := httptest.NewRecorder()
			server.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/api/join-requests?peer=channel:4&account_id=1", nil))
			if rec.Code != 503 || strings.Contains(rec.Body.String(), "Synthetic applicant") ||
				strings.Contains(rec.Body.String(), "user:9") {
				t.Fatalf("retired or unverified result reached response handoff, status=%d", rec.Code)
			}
		})
	}
}
