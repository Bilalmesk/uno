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
	// Correctly formed call requests still fail closed in normal builds, even
	// with no store/client. The endpoint cannot create a call or media answer.
	for _, mode := range []string{"false", "true"} {
		w := httptest.NewRecorder()
		s.handleOutgoingCall(w, httptest.NewRequest(http.MethodPost, "/api/call", strings.NewReader(
			"{"+identity+`,"peer":"user:3","video":`+mode+`,"offer":"sdp"}`)))
		if w.Code != http.StatusConflict || strings.Contains(w.Body.String(), "sdp") {
			t.Fatalf("unverified call accepted: %d %s", w.Code, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	s.handleEndOutgoingCall(w, httptest.NewRequest(http.MethodPost, "/api/call/end", strings.NewReader("{"+identity+"}")))
	if w.Code != http.StatusOK {
		t.Fatalf("end a retired call: %d", w.Code)
	}
}
