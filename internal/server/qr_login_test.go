package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestQRLoginRequiresConnectedPhonePane(t *testing.T) {
	s := topicsServer(t, &fakeTopics{})
	for method, want := range map[string]int{http.MethodGet: http.StatusNotFound, http.MethodPost: http.StatusBadRequest} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(method, "/api/auth/qr", nil))
		if w.Code != want || (method == http.MethodPost && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%s: code %d cache %q", method, w.Code, w.Header().Get("Cache-Control"))
		}
	}
}
