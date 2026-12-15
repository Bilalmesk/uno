package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/ipc"
	"uno/internal/tg"
)

func TestMyProfileRouteRejectsImplicitWritesAndOtherFields(t *testing.T) {
	h := New(config.Config{}, "", nil, &tg.Manager{}, nil, nil).Handler()
	for _, tc := range []struct {
		method, body string
		code         int
	}{
		{http.MethodGet, "", 401},
		{http.MethodHead, `{"account_id":"7","bio":"Private"}`, 405},
		{http.MethodPost, "{}", 405},
		{http.MethodPut, `{"account_id":"7"}`, 400},
		{http.MethodPut, `{"account_id":"07","bio":"Private"}`, 400},
		{http.MethodPut, `{"account_id":"7","bio":"Private","username":"not supported"}`, 400},
		{http.MethodPut, `{"account_id":"7","bio":"Private","peer":"user:8"}`, 400},
		{http.MethodPut, `{"account_id":"7","bio":"Private"}{}`, 400},
		{http.MethodPut, `{"account_id":"7","bio":"` + strings.Repeat("x", 4096) + `"}`, 400},
		{http.MethodPut, `{"account_id":"7","bio":""}`, 401},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, "/api/profile/self", strings.NewReader(tc.body)))
		if w.Code != tc.code {
			t.Errorf("%s: got %d want %d", tc.method, w.Code, tc.code)
		}
		if strings.Contains(w.Body.String(), "Private") {
			t.Fatal("private field echoed by error")
		}
	}
}

func TestMyProfileThroughNativePipePreservesTypedRejection(t *testing.T) {
	h := New(config.Config{}, "", nil, &tg.Manager{}, nil, nil).Handler()
	input := strings.NewReader(`{"id":1,"method":"PUT","path":"/api/profile/self","account_scope":"fixture","body":{"account_id":"7","bio":""}}` + "\n")
	var output bytes.Buffer
	if err := ipc.Serve(h, tg.NewHub(), input, &output); err != nil {
		t.Fatal(err)
	}
	var response ipc.Response
	if err := json.Unmarshal(output.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.ID != 1 || response.Status != 401 || !strings.Contains(string(response.Body), `"code":"profile_not_connected"`) {
		t.Fatalf("unexpected pipe reply: %+v", response)
	}
}

type myIPCTestProfile struct {
	got tg.MyProfilePatch
}

func (p *myIPCTestProfile) GetMyProfile(context.Context) (tg.MyProfile, error) {
	return tg.MyProfile{AccountID: "7", FirstName: "Fixture", Bio: "Seed", NameLimit: 64, BioLimit: 70}, nil
}

func (p *myIPCTestProfile) SaveMyProfile(_ context.Context, patch tg.MyProfilePatch) (tg.MyProfile, error) {
	p.got = patch
	return tg.MyProfile{AccountID: "7", FirstName: "Fixture", Bio: "", NameLimit: 64, BioLimit: 70}, nil
}

func TestMyProfileThroughNativePipeReturnsOnlyConfirmedOwnFields(t *testing.T) {
	service := &myIPCTestProfile{}
	handler := http.NewServeMux()
	for _, method := range []string{"GET", "PUT"} {
		handler.HandleFunc(method+" /api/profile/self", func(w http.ResponseWriter, r *http.Request) {
			serveMyProfile(w, r, service)
		})
	}
	input := strings.NewReader(
		`{"id":1,"method":"GET","path":"/api/profile/self","account_scope":"fixture"}` + "\n" +
			`{"id":2,"method":"PUT","path":"/api/profile/self","account_scope":"fixture","body":{"account_id":"7","bio":""}}` + "\n",
	)
	var output bytes.Buffer
	if err := ipc.Serve(handler, tg.NewHub(), input, &output); err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(&output)
	replies := map[int64]tg.MyProfile{}
	for {
		var wire ipc.Response
		if err := dec.Decode(&wire); err == io.EOF {
			break
		} else if err != nil {
			t.Fatal(err)
		}
		var item tg.MyProfile
		if wire.Status != 200 || wire.Scope != "fixture" || json.Unmarshal(wire.Body, &item) != nil {
			t.Fatalf("unexpected reply: %+v", wire)
		}
		if bytes.Contains(wire.Body, []byte("phone")) || bytes.Contains(wire.Body, []byte("username")) {
			t.Fatal("unrequested data in reply")
		}
		replies[wire.ID] = item
	}
	if len(replies) != 2 || replies[1].Bio != "Seed" || replies[2].Bio != "" || replies[2].FirstName != "Fixture" ||
		service.got.AccountID != "7" || service.got.Bio == nil || *service.got.Bio != "" || service.got.FirstName != nil {
		t.Fatal("confirmed clear and own fields did not round-trip through IPC")
	}
}
