package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/tg"
)

type fakePeerActions struct {
	blockedCalls []bool
	blockedKey   string
	reportKey    string
	reportReason string
	reportText   string
	contactKey   string
	contactFirst string
	contactLast  string
	next         tg.PeerProfile
	err          error
}

func (f *fakePeerActions) SetUserBlocked(_ context.Context, key string, blocked bool) (tg.PeerProfile, error) {
	f.blockedKey, f.blockedCalls = key, append(f.blockedCalls, blocked)
	return f.next, f.err
}

func (f *fakePeerActions) ReportPeer(_ context.Context, key, reason, comment string) error {
	f.reportKey, f.reportReason, f.reportText = key, reason, comment
	return f.err
}

func (f *fakePeerActions) AddContact(_ context.Context, key, first, last string) (tg.PeerProfile, error) {
	f.contactKey, f.contactFirst, f.contactLast = key, first, last
	return f.next, f.err
}

func peerActionRequest(t *testing.T, f *fakePeerActions, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	s := &Server{peerActions: f}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/peer-profile/block", s.handlePeerBlock)
	mux.HandleFunc("POST /api/peer-profile/report", s.handlePeerReport)
	mux.HandleFunc("POST /api/peer-profile/contact", s.handlePeerContactAdd)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, strings.NewReader(body)))
	return rec
}

func TestPeerBlockRouteConfirmsProfileAndMapsErrors(t *testing.T) {
	f := &fakePeerActions{next: tg.PeerProfile{Peer: "user:17", Kind: "user", Live: true, Blocked: true}}
	rec := peerActionRequest(t, f, "/api/peer-profile/block", `{"peer":"user:17","blocked":true}`)
	if rec.Code != http.StatusOK || f.blockedKey != "user:17" || len(f.blockedCalls) != 1 || !f.blockedCalls[0] {
		t.Fatalf("block: %d %s calls=%v", rec.Code, rec.Body.String(), f.blockedCalls)
	}
	var got tg.PeerProfile
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || !got.Blocked || got.Peer != "user:17" {
		t.Fatalf("block answer: %s (%v)", rec.Body.String(), err)
	}
	// Unblock is the same route with blocked=false.
	f.next = tg.PeerProfile{Peer: "user:17", Kind: "user", Live: true}
	rec = peerActionRequest(t, f, "/api/peer-profile/block", `{"peer":"user:17","blocked":false}`)
	if rec.Code != http.StatusOK || len(f.blockedCalls) != 2 || f.blockedCalls[1] {
		t.Fatalf("unblock: %d calls=%v", rec.Code, f.blockedCalls)
	}

	// An invalid peer or missing flag never reaches the manager.
	before := len(f.blockedCalls)
	for _, body := range []string{`{"peer":"chat:5","blocked":true}`, `{"peer":"user:17"}`, `{"peer":"user:0","blocked":true}`, `{"peer":"user:17","blocked":true,"extra":1}`} {
		if rec := peerActionRequest(t, f, "/api/peer-profile/block", body); rec.Code != http.StatusBadRequest {
			t.Fatalf("bad block body %s: %d", body, rec.Code)
		}
	}
	if len(f.blockedCalls) != before {
		t.Fatalf("invalid body called the manager: %v", f.blockedCalls)
	}

	// Typed core errors map to distinct statuses.
	for _, tc := range []struct {
		err  error
		want int
	}{
		{tg.ErrPeerActionInvalid, http.StatusBadRequest},
		{tg.ErrPeerActionOffline, http.StatusServiceUnavailable},
		{tg.ErrPeerActionUnconfirmed, http.StatusConflict},
		{errors.New("Telegram said no"), http.StatusBadGateway},
	} {
		f.err = tc.err
		if rec := peerActionRequest(t, f, "/api/peer-profile/block", `{"peer":"user:17","blocked":true}`); rec.Code != tc.want {
			t.Fatalf("error %v => %d, want %d", tc.err, rec.Code, tc.want)
		}
	}
}

func TestPeerReportAndContactRoutesForwardTheirFields(t *testing.T) {
	f := &fakePeerActions{}
	rec := peerActionRequest(t, f, "/api/peer-profile/report", `{"peer":"channel:9","reason":"spam","comment":" repeated ads "}`)
	if rec.Code != http.StatusOK || f.reportKey != "channel:9" || f.reportReason != "spam" || f.reportText != " repeated ads " {
		t.Fatalf("report: %d %s %+v", rec.Code, rec.Body.String(), f)
	}
	if rec := peerActionRequest(t, f, "/api/peer-profile/report", `{"peer":"channel:9","reason":"nonsense"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown report reason reached the core: %d", rec.Code)
	}

	f.next = tg.PeerProfile{Peer: "user:18", Kind: "user", Live: true, Contact: true}
	rec = peerActionRequest(t, f, "/api/peer-profile/contact", `{"peer":"user:18","first":"Sara","last":"Amrani"}`)
	if rec.Code != http.StatusOK || f.contactKey != "user:18" || f.contactFirst != "Sara" || f.contactLast != "Amrani" {
		t.Fatalf("contact: %d %s %+v", rec.Code, rec.Body.String(), f)
	}
	if rec := peerActionRequest(t, f, "/api/peer-profile/contact", `{"peer":"channel:9","first":"Sara"}`); rec.Code >= 500 || rec.Code == http.StatusOK {
		// The core decides kind; a shape error is a 400, a core refusal its type.
		t.Fatalf("bad contact peer: %d", rec.Code)
	}
}
