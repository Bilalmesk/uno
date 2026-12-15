package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gotd/td/telegram/dcs"

	"uno/internal/accountset"
	"uno/internal/config"
	"uno/internal/tg"
)

func TestDesktopSetupDoesNotPublishCredentialsAfterProtectedWriteFailure(t *testing.T) {
	root := t.TempDir()
	r, err := accountset.New(root, prepareAccount, tg.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	call := func(method, path, scope, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set(accountset.ScopeHeader, scope)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	var snapshot accountset.Snapshot
	if err := json.Unmarshal(call("GET", "/api/accounts/bootstrap", "", "").Body.Bytes(), &snapshot); err != nil {
		t.Fatal(err)
	}
	// Simulate a filesystem refusal under the standard protected writer.
	if err := os.Mkdir(filepath.Join(root, "credentials-shared.bin.tmp"), 0o700); err != nil {
		t.Fatal(err)
	}
	const marker = "fixture-hash-not-for-display"
	rec := call("POST", "/api/setup", snapshot.Scope, `{"api_id":1337,"api_hash":"`+marker+`"}`)
	if rec.Code < 400 || strings.Contains(rec.Body.String(), marker) || strings.Contains(rec.Body.String(), root) {
		t.Fatalf("setup failed open or exposed private input: %d", rec.Code)
	}
	var state tg.Status
	if err := json.Unmarshal(call("GET", "/api/state", snapshot.Scope, "").Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if state.Configured || state.HasAPIID || state.State != tg.StateUnconfigured {
		t.Fatal("failed storage created a configured account")
	}
	local, err := config.Load(root)
	if err != nil || local.APIID != 0 || local.APIHash != "" {
		t.Fatal("failed setup changed the local credential store")
	}
}

func TestDesktopFirstSetupConfiguresAnImmediatelyAddedAccount(t *testing.T) {
	root := t.TempDir()
	events := tg.NewHub()
	// Use the real desktop factory, setup handler, scope router and protected
	// storage, but do not open a single Telegram connection.
	offline := dcs.Plain(dcs.PlainOptions{
		Dial: func(context.Context, string, string) (net.Conn, error) {
			return nil, errors.New("offline test resolver")
		},
	})
	r, err := accountset.New(root, func(paths accountset.Paths) (accountset.Instance, error) {
		return prepareAccountWithResolver(paths, offline)
	}, events)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()

	const marker = "synthetic-telegram-app-key"
	call := func(method, path, scope, body string, want int, out any) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set(accountset.ScopeHeader, scope)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s returned %d, want %d", path, rec.Code, want)
		}
		if strings.Contains(rec.Body.String(), marker) {
			t.Fatalf("%s disclosed the app key", path)
		}
		if out != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
				t.Fatal(err)
			}
		}
	}

	var before accountset.Snapshot
	call(http.MethodGet, "/api/accounts/bootstrap", "", "", http.StatusOK, &before)
	var initial tg.Status
	call(http.MethodGet, "/api/state", before.Scope, "", http.StatusOK, &initial)
	if initial.Configured || initial.State != tg.StateUnconfigured {
		t.Fatal("clean install did not start with API setup")
	}
	call(http.MethodPost, "/api/setup", before.Scope, `{"api_id":1337,"api_hash":"`+marker+`"}`, http.StatusOK, nil)
	// Add immediately without reopening the first profile or restarting Uno.
	call(http.MethodPost, "/api/accounts/select", before.Scope, `{"add":true}`, http.StatusOK, nil)
	var after accountset.Snapshot
	call(http.MethodGet, "/api/accounts/bootstrap", "", "", http.StatusOK, &after)
	var state tg.Status
	call(http.MethodGet, "/api/state", after.Scope, "", http.StatusOK, &state)
	if !state.Configured || state.State == tg.StateUnconfigured {
		t.Fatal("added account repeated API setup")
	}
	if after.Active == before.Active || after.Scope == before.Scope || state.Self != nil || state.Phone != "" {
		t.Fatal("added profile did not start a new account sign-in")
	}
	addedPaths, err := accountset.ProfilePaths(root, after.Active)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(addedPaths.Session); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("app key reuse copied an account session")
	}
	if _, err := os.Stat(filepath.Join(addedPaths.Dir, "credentials.bin")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("app key reuse wrote a redundant profile copy")
	}
	call(http.MethodPost, "/api/setup", before.Scope, `{"api_id":2,"api_hash":"stale"}`, http.StatusConflict, nil)
	call(http.MethodPost, "/api/setup", after.Scope, `{"api_id":2,"api_hash":"different"}`, http.StatusBadRequest, nil)
	id, hash, ok, err := config.LoadShared(root)
	if err != nil || !ok || id != 1337 || hash != marker {
		t.Fatal("a later setup replaced the first pair")
	}
}
