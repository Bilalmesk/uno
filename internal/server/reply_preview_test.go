package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"uno/internal/store"
	"uno/internal/tg"
)

// The history answer carries what a quote needs: the name and first line of the
// message it quotes, read from the cache, so the page never asks for a message
// this device already holds. This is the link between the store's answer and the
// page - if serveMessages stopped sending it, the quote would go back to asking
// and nothing else would notice.
func TestHistoryAnswerCarriesQuotedMessages(t *testing.T) {
	const key = "user:1"
	// The quoted message is in the store and not in the page, which is the case
	// a quote has to survive.
	quoted := store.Message{PeerKey: key, MsgID: 10, SenderKey: "user:1", Text: "the message the reply quotes"}
	reply := store.Message{PeerKey: key, MsgID: 11, SenderKey: "user:1", Text: "a reply", ReplyTo: 10}
	source := messageHistoryFixture{page: func(context.Context, string, int, int) (tg.MessagePage, error) {
		return tg.MessagePage{Messages: []store.Message{reply}}, nil
	}}
	st, handler := fixtureMessageHistoryHandler(t, []store.Message{quoted, reply}, source)
	if err := st.UpsertPeer(store.Peer{Key: key, Kind: store.KindUser, ID: 1, Title: "Bilal"}); err != nil {
		t.Fatal(err)
	}

	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/messages?peer="+key, nil))
	var body struct {
		Messages []store.Message
		Replies  map[int]store.ReplyPreview
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusOK {
		t.Fatalf("history answer: status %d, error %v", w.Code, err)
	}
	if len(body.Messages) != 1 || body.Messages[0].MsgID != 11 {
		t.Fatalf("the page is the reply alone: %+v", body.Messages)
	}
	preview, ok := body.Replies[10]
	if !ok {
		t.Fatalf("the answer carries no preview for the quoted message: %+v", body.Replies)
	}
	if preview.Name != "Bilal" || preview.Text != "the message the reply quotes" {
		t.Fatalf("preview: %+v", preview)
	}
}
