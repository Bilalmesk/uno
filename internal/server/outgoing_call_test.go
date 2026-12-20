package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

func TestCallRouteGuards(t *testing.T) {
	s := &Server{mgr: &tg.Manager{}}
	const identity = `"id":"f768145d-7772-45fe-a8ef-58c92cdc2577","account":"42"`
	for _, body := range []string{
		`{}`,
		`{` + identity + `,"peer":"chat:3","video":false,"offer":"sdp"}`,
		`{` + identity + `,"peer":"user:3","offer":"sdp"}`,
		`{` + identity + `,"peer":"user:3","video":false,"offer":"sdp","access_hash":7}`,
		`{` + identity + `,"peer":"user:3","video":false,"offer":"sdp"}{}`,
	} {
		w := httptest.NewRecorder()
		s.handleOutgoingCall(w, httptest.NewRequest(http.MethodPost, "/api/call", strings.NewReader(body)))
		if w.Code != http.StatusBadRequest {
			t.Errorf("accepted %s", body)
		}
	}
	w := httptest.NewRecorder()
	s.handleEndOutgoingCall(w, httptest.NewRequest(http.MethodPost, "/api/call/end", strings.NewReader("{"+identity+"}")))
	if w.Code != http.StatusOK {
		t.Fatalf("end a retired call: %d", w.Code)
	}
}
