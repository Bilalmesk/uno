package server

import (
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestMessageActionContract(t *testing.T) {
	dir := t.TempDir()
	hub := tg.NewHub()
	server := New(config.Config{}, dir, nil, tg.New(dir, config.Config{}, nil, hub), hub, nil)
	for _, c := range []struct {
		path, body string
		status     int
	}{
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11,12]}`, 503},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11,11]}`, 400},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11,-2]}`, 400},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11,1000000000004]}`, 400},
		{"/api/forward", `{"from":"user:04","to":"channel:7","ids":[11]}`, 400},
		{"/api/forward", `{"from":"user:4","to":"user:4","ids":[11]}`, 400},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11],"drop_author":true}`, 503},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11],"drop_media_captions":true}`, 400},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11],"silent":true,"drop_author":true,"drop_media_captions":true}`, 503},
		{"/api/forward", `{"from":"user:4","to":"channel:7","ids":[11],"unknown":true}`, 400},
		{"/api/edit", `{"peer":"user:4","id":11,"text":"Corrected"}`, 503},
		{"/api/edit", `{"peer":"user:4","id":0,"text":"Corrected"}`, 400},
		{"/api/edit", `{"peer":"user:4","id":11,"text":"Corrected"} {}`, 400},
	} {
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, httptest.NewRequest("POST", c.path, strings.NewReader(c.body)))
		if w.Code != c.status || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s %s: got %d %s; want %d no-store", c.path, c.body, w.Code, w.Body.String(), c.status)
		}
	}
}
