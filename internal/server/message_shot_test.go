package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

type shotRouteFixture struct {
	calls int
	err   error
}

func (f *shotRouteFixture) VerifyShotSources(_ context.Context, peer string, ids []int, sources map[int]tg.ShotRevision) (string, error) {
	f.calls++
	if peer != "chat:5" || len(ids) != 1 || sources[ids[0]].Text != "ordinary" {
		return "", tg.ErrShotSource
	}
	return strings.Repeat("a", 64), f.err
}

func TestShotVerificationRouteRequiresExactBoundedProof(t *testing.T) {
	f := &shotRouteFixture{}
	s := &Server{shot: f}
	const valid = `{"peer":"chat:5","ids":[12],"sources":{"12":{"text":"ordinary","edit_ts":0,"entities":"","media_kind":"","photo_revision":"","sender_key":"","ts":1,"out":false,"reactions":"","reply_to":0}}}`
	call := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		s.handleShotVerification(w, httptest.NewRequest(http.MethodPost, "/api/message-shot/verify", strings.NewReader(body)))
		return w
	}
	for _, body := range []string{`{}`, strings.Replace(valid, `"ids":[12]`, `"ids":[12,12]`, 1),
		strings.Replace(valid, `"out":false`, `"out":false,"unexpected":true`, 1), valid + "{}"} {
		if w := call(body); w.Code != http.StatusBadRequest || f.calls != 0 {
			t.Fatalf("invalid request code=%d calls=%d", w.Code, f.calls)
		}
	}
	if w := call(valid); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"proof"`) || f.calls != 1 {
		t.Fatalf("allowed request code=%d calls=%d", w.Code, f.calls)
	}
	f.err = tg.ErrShotSource
	if w := call(valid); w.Code != http.StatusConflict || strings.Contains(w.Body.String(), `"proof"`) {
		t.Fatalf("refused request code=%d", w.Code)
	}
}
