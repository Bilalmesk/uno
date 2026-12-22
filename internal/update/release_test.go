package update

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func releaseResponse(t *testing.T, tag, body string) string {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"tag_name": tag, "body": body})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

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

func TestReleaseNotesUseOnlyTheSingleMarkedSummary(t *testing.T) {
	summary := "## This build at a glance\n\n### Chats and folders\n- Faster chat search\n- الصور تظهر بشكل أوضح"
	body := "<p>Product line</p>\n\n## Install Uno\n\n" +
		"- [Windows Setup](https://example.invalid/setup.exe)\n\n" +
		summaryStart + "\n" + summary + "\n" + summaryEnd + "\n\n" +
		"<details>\n<summary>Full changes, known limits and tests</summary>\n# Uno 0.1.51\nDetails stay on GitHub.\n</details>"
	for name, input := range map[string]string{"LF": body, "CRLF": strings.ReplaceAll(body, "\n", "\r\n")} {
		c := testClient(t, releaseResponse(t, "v0.1.51", input))
		checked, err := c.Check(context.Background(), "0.1.50")
		if err != nil || checked.Available == nil || checked.Available.Notes != summary {
			t.Fatalf("%s latest path: %+v, %v", name, checked, err)
		}
		installed, err := c.Notes(context.Background(), "0.1.51")
		if err != nil || installed.Notes != summary {
			t.Fatalf("%s current path: %+v, %v", name, installed, err)
		}
	}
}

func TestReleaseNotesMarkedSummarySurvivesTextOutsideTheMarkers(t *testing.T) {
	summary := "## This build at a glance\n\n### Media and downloads\n- A download says when it is waiting."
	body := strings.Repeat("intro ", 2500) + "\n" +
		summaryStart + "\n" + summary + "\n" + summaryEnd + "\n" +
		strings.Repeat("appendix ", 2500) + "\n"
	c := testClient(t, releaseResponse(t, "v0.1.51", body))
	checked, err := c.Check(context.Background(), "0.1.50")
	if err != nil || checked.Available == nil || checked.Available.Notes != summary {
		t.Fatalf("latest path: %+v, %v", checked, err)
	}
	installed, err := c.Notes(context.Background(), "0.1.51")
	if err != nil || installed.Notes != summary {
		t.Fatalf("current path: %+v, %v", installed, err)
	}
}

func TestReleaseNotesRejectMalformedRepeatedOrOversizedMarkers(t *testing.T) {
	summary := "## This build at a glance\n\n### Chats and folders\n- Faster chat search"
	valid := summaryStart + "\n" + summary + "\n" + summaryEnd
	for name, body := range map[string]string{
		"start without end":                 "Before\n" + summaryStart + "\n" + summary,
		"end without start":                 "Before\n" + summary + "\n" + summaryEnd + "\nAfter",
		"closer before opener":              summaryEnd + "\n" + summary + "\n" + summaryStart,
		"markers not standalone":            "Before " + summaryStart + "\n" + summary + "\n" + summaryEnd + " after",
		"both markers on one line":          summaryStart + summaryEnd,
		"two starts":                        summaryStart + "\n" + summaryStart + "\n" + summary + "\n" + summaryEnd,
		"two ends":                          summaryStart + "\n" + summary + "\n" + summaryEnd + "\n" + summaryEnd,
		"two pairs":                         valid + "\n" + valid,
		"duplicate marker after limit":      valid + "\n" + strings.Repeat("x", notesLimit+100) + "\n" + valid,
		"empty summary":                     summaryStart + "\n\n" + summaryEnd,
		"summary over display limit":        summaryStart + "\n" + strings.Repeat("x", notesLimit+1) + "\n" + summaryEnd,
		"over limit alone but valid closer": summaryStart + "\n" + strings.Repeat("y", notesLimit+1) + "\nMore\n" + summaryEnd,
	} {
		c := testClient(t, releaseResponse(t, "v0.1.51", body))
		checked, err := c.Check(context.Background(), "0.1.50")
		if err != nil || checked.Available == nil || checked.Available.Notes != "" {
			t.Fatalf("%s: latest path kept inline notes: %+v, %v", name, checked, err)
		}
		installed, err := c.Notes(context.Background(), "0.1.51")
		if err != nil || installed.Notes != "" {
			t.Fatalf("%s: current path kept inline notes: %+v, %v", name, installed, err)
		}
	}
}

func TestReleaseNotesWithoutMarkersKeepLegacyBehaviour(t *testing.T) {
	c := testClient(t, releaseResponse(t, "v0.1.51", "  Legacy notes\n- <script>stays text</script>  "))
	checked, err := c.Check(context.Background(), "0.1.50")
	if err != nil || checked.Available == nil || checked.Available.Notes != "Legacy notes\n- <script>stays text</script>" {
		t.Fatalf("latest path: %+v, %v", checked, err)
	}
	installed, err := c.Notes(context.Background(), "0.1.51")
	if err != nil || installed.Notes != "Legacy notes\n- <script>stays text</script>" {
		t.Fatalf("current path: %+v, %v", installed, err)
	}
	long := strings.Repeat("a", notesLimit+5)
	c = testClient(t, releaseResponse(t, "v0.1.51", long))
	checked, err = c.Check(context.Background(), "0.1.50")
	if err != nil || checked.Available == nil || checked.Available.Notes != strings.Repeat("a", notesLimit)+"…" {
		t.Fatalf("legacy cap changed: %d, %v", len(checked.Available.Notes), err)
	}
}

func TestReleaseTemplateCarriesOneMarkedSummary(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "releases", "TEMPLATE.md"))
	if err != nil {
		t.Fatal(err)
	}
	notes := releaseNotes(string(raw))
	if !strings.HasPrefix(notes, "## This build at a glance\n") {
		t.Fatalf("template summary missing: %q", notes)
	}
	for _, leaked := range []string{"Install Uno", "Uno-Setup-", "<details>", "Full changes", summaryStart, summaryEnd, "Windows Setup"} {
		if strings.Contains(notes, leaked) {
			t.Fatalf("template summary leaked %q: %q", leaked, notes)
		}
	}
	if !strings.Contains(notes, "\n### ") || !strings.Contains(notes, "\n- ") {
		t.Fatalf("template summary does not show grouped bullets: %q", notes)
	}
}

// The template has to distinguish a note with no markers (legacy full body,
// capped) from a note with an incomplete or malformed marker pair (no inline
// notes, GitHub button only).
func TestReleaseTemplateExplainsLegacyAndMalformedMarkers(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "releases", "TEMPLATE.md"))
	if err != nil {
		t.Fatal(err)
	}
	flat := strings.Join(strings.Fields(string(raw)), " ")
	for _, want := range []string{
		"A body with both markers absent keeps the legacy behaviour: the app shows the whole trimmed body, capped at 12,000 characters.",
		"If either marker is missing, repeated or not on its own line, if the block is empty or over 12,000 characters, no inline notes are sent and the app shows only the exact-version GitHub button.",
	} {
		if !strings.Contains(flat, want) {
			t.Fatalf("releases/TEMPLATE.md does not explain markers correctly: missing %q", want)
		}
	}
}

// The testing copy keeps the maintainer's two-account practice stated as a
// practice, while the blanket "not proven" caveats stay out of the README, the
// site FAQ and the release template's instructions.
func TestTestingCopyKeepsThePracticeAndDropsBlanketCaveats(t *testing.T) {
	template := readFlat(t, filepath.Join("..", "..", "releases", "TEMPLATE.md"))
	readme := readFlat(t, filepath.Join("..", "..", "README.md"))
	faq := readFlat(t, filepath.Join("..", "..", "docs", "index.html"))
	const practice = "manually tests each release with two Telegram accounts"
	for name, text := range map[string]string{"README.md": readme, "docs/index.html": faq, "releases/TEMPLATE.md": template} {
		if !strings.Contains(text, practice) {
			t.Fatalf("%s dropped the maintainer's two-account practice", name)
		}
	}
	for name, text := range map[string]string{"README.md": readme, "docs/index.html": faq, "releases/TEMPLATE.md": template} {
		lower := strings.ToLower(text)
		for _, banned := range []string{"not proven", "no real account", "cannot prove", "keep those sentences", "every release note from this version on says"} {
			if strings.Contains(lower, banned) {
				t.Fatalf("%s still carries the old blanket caveat %q", name, banned)
			}
		}
	}
}

func readFlat(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(strings.Fields(string(raw)), " ")
}
