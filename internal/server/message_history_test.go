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
	history func(context.Context, string, int, int) ([]store.Message, error)
	around  func(context.Context, string, int) ([]store.Message, error)
	after   func(context.Context, string, int, int) ([]store.Message, error)
}

func (f messageHistoryFixture) Status() tg.Status { return tg.Status{State: tg.StateReady} }

func (f messageHistoryFixture) History(ctx context.Context, peer string, before, limit int) ([]store.Message, error) {
	if f.history == nil {
		return nil, errors.New("unexpected normal history request")
	}
	return f.history(ctx, peer, before, limit)
}

func (f messageHistoryFixture) HistoryAround(ctx context.Context, peer string, id int) ([]store.Message, error) {
	if f.around == nil {
		return nil, errors.New("unexpected exact history request")
	}
	return f.around(ctx, peer, id)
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
