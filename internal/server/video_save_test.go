package server

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/nativeexport"
)

func TestVideoSaveCannotAcceptAWebDestination(t *testing.T) {
	s := &Server{}
	path := filepath.Join(t.TempDir(), "movie.mp4")
	for _, tc := range []struct {
		trusted bool
		body    string
		status  int
	}{
		{false, `{}`, http.StatusNotFound},
		{false, `{"peer":"user:5","msg_id":1,"destination":"C:\fake.mp4","picked_video":true}`, http.StatusNotFound},
		{false, `{"peer":"user:5","msg_id":1,"directory":"/forged","automatic_video":true}`, http.StatusNotFound},
		{false, `{"peer":"user:5","msg_id":1,"directory":"","picked_video":true}`, http.StatusNotFound},
		{true, `{"peer":"user:5","msg_id":-1,"destination":"never"}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1,"destination":"relative.mp4"}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1,"directory":null}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1,"directory":false}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1,"directory":"","destination":""}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1,"directory":"","destination":"x.mp4"}`, http.StatusBadRequest},
		{true, `{"peer":"user:5","msg_id":1,"directory":"","automatic_video":true}`, http.StatusBadRequest},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, nativeexport.Path, strings.NewReader(tc.body))
		r.Header.Set("X-Uno-Account-Scope", "fixture")
		r.Header.Set("X-Uno-Native-Video", "true")
		if tc.trusted {
			r = r.WithContext(nativeexport.WithPicker(r.Context()))
		}
		s.handleVideoSave(w, r)
		if w.Code != tc.status || strings.Contains(w.Body.String(), path) {
			t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}
}
