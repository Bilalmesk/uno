package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

type fakeDraftSaver struct {
	calls []struct{ peer, text string }
	err   error
}

func (f *fakeDraftSaver) SaveDraft(_ context.Context, peer, text string, entities []tg.TextEntity) error {
	f.calls = append(f.calls, struct{ peer, text string }{peer, text})
	return f.err
}

func postDraft(t *testing.T, f *fakeDraftSaver, body string) *httptest.ResponseRecorder {
	t.Helper()
	s := &Server{draft: f}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/draft", s.handleDraft)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/draft", strings.NewReader(body)))
	return rec
}

func TestDraftRouteValidatesAndForwards(t *testing.T) {
	f := &fakeDraftSaver{}
	if rec := postDraft(t, f, `{"peer":"user:17","text":"half a thought"}`); rec.Code != http.StatusOK || len(f.calls) != 1 ||
		f.calls[0].peer != "user:17" || f.calls[0].text != "half a thought" {
		t.Fatalf("draft: %d %s %+v", rec.Code, rec.Body.String(), f.calls)
	}
	// An empty text is a real call: it clears the server draft.
	if rec := postDraft(t, f, `{"peer":"user:17","text":""}`); rec.Code != http.StatusOK || len(f.calls) != 2 || f.calls[1].text != "" {
		t.Fatalf("clear: %d %+v", rec.Code, f.calls)
	}
	// A chat can be any kind of chat, and any valid peer is forwarded.
	if rec := postDraft(t, f, `{"peer":"chat:5","text":"group draft"}`); rec.Code != http.StatusOK || len(f.calls) != 3 || f.calls[2].peer != "chat:5" {
		t.Fatalf("group draft: %d %+v", rec.Code, f.calls)
	}
	// A malformed body, missing text or invalid peer never reaches the core.
	callsBefore := len(f.calls)
	for _, body := range []string{`{"peer":"user:0","text":"x"}`, `{"peer":"user:17"}`, `{"peer":"user:17","text":"x","extra":1}`, `not json`} {
		if rec := postDraft(t, f, body); rec.Code != http.StatusBadRequest {
			t.Fatalf("bad body %q: %d", body, rec.Code)
		}
	}
	if len(f.calls) != callsBefore {
		t.Fatalf("bad bodies reached the core: %+v", f.calls)
	}
	// Over the shared 4096-unit ceiling is a 400 before the call.
	long := strings.Repeat("a", tg.MaxMessageTextUnits+1)
	if rec := postDraft(t, f, `{"peer":"user:17","text":"`+long+`"}`); rec.Code != http.StatusBadRequest || len(f.calls) != callsBefore {
		t.Fatalf("long draft: %d calls=%d", rec.Code, len(f.calls))
	}
	// Typed core errors map to their statuses.
	for _, tc := range []struct {
		err  error
		want int
	}{
		{tg.ErrDraftOffline, http.StatusServiceUnavailable},
		{tg.ErrMessageTooLong, http.StatusBadRequest},
		{tg.ErrMessageEmpty, http.StatusBadRequest},
	} {
		f.err = tc.err
		if rec := postDraft(t, f, `{"peer":"user:17","text":"x"}`); rec.Code != tc.want {
			t.Fatalf("error %v => %d, want %d", tc.err, rec.Code, tc.want)
		}
	}
}
