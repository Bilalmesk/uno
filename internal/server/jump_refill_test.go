package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"uno/internal/store"
)

// A jump is the request the page sends when a chat opens at the first message
// the person had not read. That message arrived while the chat was closed, so
// the cache does not hold it. Before #462 the route answered from the cache
// alone, said 404, and every channel with unread opened on the failure screen.
func TestUnreadJumpAsksTelegramForTheWindow(t *testing.T) {
	const peer = "channel:801"
	asked := 0
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: peer, MsgID: 900, Text: "newer, cached"},
	}, messageHistoryFixture{around: func(_ context.Context, p string, id int) ([]store.Message, error) {
		asked++
		if p != peer || id != 501 {
			t.Fatalf("the refill asked for %s at %d", p, id)
		}
		return []store.Message{
			{PeerKey: peer, MsgID: 501, Text: "the unread anchor"},
			{PeerKey: peer, MsgID: 900, Text: "newer, cached"},
		}, nil
	}})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&around=501&refill=1", nil))
	var body struct {
		Messages []store.Message
	}
	err := json.Unmarshal(w.Body.Bytes(), &body)
	if w.Code != http.StatusOK || asked != 1 || err != nil || len(body.Messages) != 2 || body.Messages[0].MsgID != 501 {
		t.Fatalf("a jump refills from Telegram: status %d, asked %d, messages %+v, error %v, body %s",
			w.Code, asked, body.Messages, err, w.Body.String())
	}
}

// The same request without the parameter is the behaviour the page had before
// #462: the cache answers, and a cache that does not hold the anchor says the
// message is gone. This is the mutation for the test above - if the route stops
// reading the parameter, the test above fails and this one still passes.
func TestUnreadJumpWithoutRefillStaysOnTheCache(t *testing.T) {
	const peer = "channel:802"
	asked := 0
	_, handler := fixtureMessageHistoryHandler(t, []store.Message{
		{PeerKey: peer, MsgID: 900, Text: "newer, cached"},
	}, messageHistoryFixture{around: func(_ context.Context, _ string, _ int) ([]store.Message, error) {
		asked++
		return nil, errors.New("the cache-only path must not ask Telegram")
	}})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&around=501", nil))
	if w.Code != http.StatusNotFound || asked != 0 {
		t.Fatalf("a cache-only around is not a refill: status %d, asked %d, body %s", w.Code, asked, w.Body.String())
	}
}

// An unanswered refill is not the unread being lost, and it must not be
// reported as the message being gone: the page opens the newest messages and
// says what happened instead.
func TestUnreadJumpReportsAnUnansweredRefill(t *testing.T) {
	const peer = "channel:803"
	_, handler := fixtureMessageHistoryHandler(t, nil, messageHistoryFixture{
		around: func(_ context.Context, _ string, _ int) ([]store.Message, error) {
			return nil, context.DeadlineExceeded
		}})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&around=501&refill=1", nil))
	var body map[string]string
	err := json.Unmarshal(w.Body.Bytes(), &body)
	if w.Code != http.StatusBadGateway || err != nil || body["code"] != "jump_unavailable" {
		t.Fatalf("an unanswered refill says so: status %d, code %q, error %v, body %s",
			w.Code, body["code"], err, w.Body.String())
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("an unanswered refill is not cacheable: Cache-Control %q", got)
	}
}

func TestOnlyUnreadRefillCanAdvancePastMissingID(t *testing.T) {
	const peer = "channel:801"
	_, handler := fixtureMessageHistoryHandler(t, nil, messageHistoryFixture{
		unread: func(_ context.Context, p string, first int) ([]store.Message, int, error) {
			if p != peer || first != 501 {
				t.Fatalf("requested %s/%d", p, first)
			}
			return []store.Message{{PeerKey: peer, MsgID: 500}, {PeerKey: peer, MsgID: 503}}, 503, nil
		},
		around: func(context.Context, string, int) ([]store.Message, error) { return nil, nil },
	})
	for _, test := range []struct {
		params         string
		status, anchor int
	}{
		{"&refill=1", http.StatusOK, 503},
		{"&linked=1&refill=1", http.StatusNotFound, 0},
		{"", http.StatusNotFound, 0},
	} {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+peer+"&around=501"+test.params, nil))
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		got, _ := body["unread_anchor"].(float64)
		if w.Code != test.status || int(got) != test.anchor {
			t.Fatalf("%s: %d %s", test.params, w.Code, w.Body)
		}
	}
}
