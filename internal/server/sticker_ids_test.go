package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

func TestStickerID(t *testing.T) {
	for _, id := range []int64{1, 5361600000000000001, 5361600000000000002, 9223372036854775807} {
		if got, ok := stickerID(strconv.FormatInt(id, 10)); !ok || got != id {
			t.Fatalf("id %d became %d", id, got)
		}
	}
	s := new(Server)
	reject := func(handler http.HandlerFunc, path, body string) {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		handler(w, req)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s %s: status %d", path, body, w.Code)
		}
	}
	for _, query := range []string{"collection=unknown", "collection=gifs&set=1", "collection=gifs&collection=recent", "set=1&set=2"} {
		reject(s.handleStickerSet, "/api/sticker-set?"+query, "")
	}
	for _, body := range []string{`{"action":"clear-recent","doc":"1"}`, `{"action":"unknown","doc":"1"}`, `{"action":"favorite","doc":42}`, `{"action":"remove-gif","doc":"01"}`} {
		reject(s.handleStickerCollection, "/api/sticker-collection", body)
	}
	send := func(raw string) { reject(s.handleSendSticker, "/api/send-sticker", `{"peer":"user:1","doc":`+raw+`}`) }
	for _, bad := range []string{"", "0", "-1", "+1", "01", " 1", "1 ", "1.0", "1e2", "9223372036854775808"} {
		reject(s.handleStickerSet, "/api/sticker-set?set="+url.QueryEscape(bad), "")
		reject(s.handleSticker, "/api/sticker?doc=1,"+url.QueryEscape(bad), "")
		send(strconv.Quote(bad))
	}
	for _, bad := range []string{"null", "true", "1", "5361600000000000001"} {
		send(bad)
	}
	reject(s.handleSticker, "/api/sticker?doc="+strings.Repeat("1,", 60)+"2", "")
}
