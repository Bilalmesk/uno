package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"uno/internal/accountset"
)

func TestUnconfiguredAccountAllowsOnlySyntheticPlaybackProbe(t *testing.T) {
	t.Setenv("UNO_MEDIA_PROBE", "")
	dir := t.TempDir()
	paths, err := accountset.ProfilePaths(dir, accountset.Primary)
	if err != nil {
		t.Fatal(err)
	}
	account, err := prepareAccount(paths)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		account.Invalidate()
		account.Retire()
		account.Close()
	})
	call := func(method, target, body string) *httptest.ResponseRecorder {
		t.Helper()
		res := httptest.NewRecorder()
		account.Handler.ServeHTTP(res, httptest.NewRequest(method, target, strings.NewReader(body)))
		return res
	}
	if got := call("GET", "/api/play?probe=1", ""); got.Code != http.StatusConflict {
		t.Fatalf("probe is available without its test flag: %d", got.Code)
	}
	t.Setenv("UNO_MEDIA_PROBE", "1")
	for _, target := range []string{"/api/play?peer=user:1&id=3", "/api/dialogs", "/api/messages?peer=user:1"} {
		if got := call("GET", target, ""); got.Code != http.StatusConflict {
			t.Fatalf("%s bypasses pre-login account gating: %d", target, got.Code)
		}
	}
	got := call("GET", "/api/play?probe=1", "")
	if got.Code != http.StatusOK {
		t.Fatalf("synthetic probe cannot start before login: %d %s", got.Code, got.Body.String())
	}
	var playback struct{ URL string }
	if err := json.Unmarshal(got.Body.Bytes(), &playback); err != nil || playback.URL == "" {
		t.Fatalf("probe did not return a local fixture URL: %v", err)
	}
	req, err := http.NewRequest("GET", playback.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Range", "bytes=0-15")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusPartialContent || !bytes.Contains(b, []byte("ftyp")) {
		t.Fatalf("probe URL did not serve a seekable MP4 fixture: %d %x %v", resp.StatusCode, b, err)
	}
	if got := call("POST", "/api/probe-result", `{"result":"synthetic test completed"}`); got.Code != http.StatusOK {
		t.Fatalf("probe cannot record its result before login: %d", got.Code)
	}
	t.Setenv("UNO_MEDIA_PROBE", "")
	if got := call("POST", "/api/probe-result", `{"result":"must be disabled"}`); got.Code != http.StatusConflict {
		t.Fatalf("probe result accepted without test flag: %d", got.Code)
	}
}
