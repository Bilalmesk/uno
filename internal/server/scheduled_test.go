package server

import (
	"context"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"uno/internal/config"
	"uno/internal/tg"
)

func TestScheduleTextHTTP(t *testing.T) {
	date := int(time.Now().Unix()) + 3600
	body := fmt.Sprintf(`{"account":"17","peer":"user:4","text":"hello","silent":true,"schedule_date":%d}`, date)
	calls := 0
	submit := func(ctx context.Context, draft tg.ScheduledText) error {
		calls++
		if _, ok := ctx.Deadline(); !ok || draft.Account != "17" || draft.Peer != "user:4" || draft.Text != "hello" || !draft.Silent || draft.ScheduleDate != date {
			t.Fatalf("wrong draft %+v", draft)
		}
		if calls > 1 {
			return context.Canceled
		}
		return nil
	}
	for _, invalid := range []string{
		body + "{}", strings.Replace(body, "user:4", "user:04", 1), strings.Replace(body, "hello", " ", 1),
		strings.Replace(body, "hello", strings.Repeat("x", 4097), 1), strings.Replace(body, `"17"`, `"0"`, 1),
		strings.Replace(body, "schedule_date", "typo", 1), strings.Replace(body, fmt.Sprint(date), "0", 1),
		`{"account":"17","peer":"user:4","text":"hello"}`,
	} {
		w := httptest.NewRecorder()
		serveScheduleText(w, httptest.NewRequest("POST", "/api/schedule-text", strings.NewReader(invalid)), submit)
		if w.Code != 400 || calls != 0 {
			t.Fatalf("invalid draft reached submit: %d, %d", w.Code, calls)
		}
	}
	for i, want := range []int{200, 502} {
		w := httptest.NewRecorder()
		serveScheduleText(w, httptest.NewRequest("POST", "/api/schedule-text", strings.NewReader(body)), submit)
		if w.Code != want || calls != i+1 || strings.Contains(w.Body.String(), "hello") || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(w.Code, w.Body.String())
		}
	}
}

func TestScheduledHTTP(t *testing.T) {
	dir := t.TempDir()
	hub := tg.NewHub()
	s := New(config.Config{}, dir, nil, tg.New(dir, config.Config{}, nil, hub), hub, nil)
	for _, tc := range []struct {
		method, query string
		code          int
	}{
		{"GET", "", 400}, {"GET", "peer=user:01", 400}, {"GET", "peer=chat:4&peer=user:1", 400}, {"GET", "peer=channel:7&hash=8", 400}, {"GET", "peer=user:4&%zz", 400}, {"GET", "peer=user:7", 502}, {"POST", "peer=user:4", 405},
	} {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(tc.method, "/api/scheduled?"+tc.query, nil))
		if w.Code != tc.code || (tc.method == "GET" && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%+v got %d", tc, w.Code)
		}
	}
	w := httptest.NewRecorder()
	serveScheduled(w, httptest.NewRequest("GET", "/api/scheduled?peer=user:4", nil), func(ctx context.Context, key string) (tg.ScheduledHistory, error) {
		if _, ok := ctx.Deadline(); !ok || key != "user:4" {
			t.Fatal("incorrect deadline or peer")
		}
		return tg.ScheduledHistory{Peer: "user:5", Items: []tg.ScheduledItem{{Preview: "unrelated"}}}, nil
	})
	if w.Code != 502 || strings.Contains(w.Body.String(), "unrelated") {
		t.Fatal(w.Body.String())
	}
}
