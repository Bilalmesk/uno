package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOnlyStageCancellationMayBypassOfflineRouteFilter(t *testing.T) {
	for _, tc := range []struct {
		method string
		path   string
		want   bool
	}{
		{http.MethodPost, "/api/large-upload/cancel", true},
		{http.MethodGet, "/api/large-upload/cancel", false},
		{http.MethodPost, "/api/large-upload/cancel?peer=other", false},
		{http.MethodPost, "/api/%6carge-upload/cancel", false},
		{http.MethodPost, "/api/large-upload/begin", false},
		{http.MethodPost, "/api/large-upload/send", false},
		{http.MethodPost, "/api/large-upload/chunk", false},
	} {
		if got := localAttachmentCleanup(httptest.NewRequest(tc.method, tc.path, nil)); got != tc.want {
			t.Errorf("%s %s accepted = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
}
