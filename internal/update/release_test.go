package update

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testClient(t *testing.T, body string) *Client {
	t.Helper()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "" {
			t.Errorf("unexpected GitHub request: %s %s", r.Method, r.URL.Path)
		}
		fmt.Fprint(w, body)
	}))
	t.Cleanup(s.Close)
	return &Client{http: s.Client(), root: s.URL + "/"}
}

func TestCheckOnlyOffersNewerPublishedStableVersions(t *testing.T) {
	for _, tc := range []struct {
		current, tag   string
		extra          string
		available, bad bool
	}{
		{"0.1.50", "v0.1.51", "", true, false},
		{"0.9.9", "v0.10.0", "", true, false},
		{"0.1.50", "v0.1.50", "", false, false},
		{"0.1.51", "v0.1.50", "", false, false},
		{"0.1.50", "v0.1.51-rc.1", "", false, true},
		{"0.1.50", "v0.1.51", `,"draft":true`, false, true},
		{"0.1.50", "v0.1.51", `,"prerelease":true`, false, true},
		{"0.1.50", "v0.1.051", "", false, true},
		{"0.1.50", "v0.1.429496729600", "", false, true},
	} {
		c := testClient(t, fmt.Sprintf(`{"tag_name":%q,"body":"<img src=untrusted>","html_url":"https://example.invalid/"%s}`, tc.tag, tc.extra))
		out, err := c.Check(context.Background(), tc.current)
		if (err != nil) != tc.bad || (out.Available != nil) != tc.available {
			t.Fatalf("%s → %s: got %+v, %v", tc.current, tc.tag, out, err)
		}
		if out.Available != nil && (out.Available.URL != releaseRoot+tc.tag || out.Available.Notes != "<img src=untrusted>") {
			t.Fatalf("release returned unexpected URL or notes: %+v", out.Available)
		}
	}
}

func TestNotesMustMatchTheInstalledVersion(t *testing.T) {
	c := testClient(t, `{"tag_name":"v0.1.50","body":"Installed-version notes"}`)
	if r, err := c.Notes(context.Background(), "0.1.50"); err != nil || r.Notes != "Installed-version notes" {
		t.Fatalf("notes: %+v %v", r, err)
	}
	if _, err := c.Notes(context.Background(), "0.1.51"); err == nil {
		t.Fatal("returned notes for the wrong version")
	}
	c = testClient(t, strings.Repeat("x", 1<<20+1))
	if _, err := c.Check(context.Background(), "0.1.0"); err == nil {
		t.Fatal("oversized response accepted")
	}
}
