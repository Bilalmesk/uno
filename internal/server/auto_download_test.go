package server

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

func autoDownloadServer(t *testing.T) http.Handler {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := tg.New(t.TempDir(), config.Config{}, st, tg.NewHub())
	return New(config.Config{}, "", st, mgr, tg.NewHub(), nil).Handler()
}

func autoDownloadCall(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
	return rec
}

// The untouched state a person who never opens the section gets: photos,
// videos and voice on, files off, ten megabytes.
func TestAutoDownloadStartsAtTheOrdinaryClient(t *testing.T) {
	h := autoDownloadServer(t)
	rec := autoDownloadCall(h, http.MethodGet, "/api/auto-download", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET = %d %s", rec.Code, rec.Body.String())
	}
	for _, want := range []string{`"photos":true`, `"videos":true`, `"files":false`, `"voice":true`, `"limit_mb":10`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("GET body %s is missing %s", rec.Body.String(), want)
		}
	}
}

func TestAutoDownloadSavesWhatItIsGiven(t *testing.T) {
	h := autoDownloadServer(t)
	body := `{"photos":true,"videos":false,"files":true,"voice":true,"limit_mb":25}`
	if rec := autoDownloadCall(h, http.MethodPost, "/api/auto-download", body); rec.Code != http.StatusOK {
		t.Fatalf("POST = %d %s", rec.Code, rec.Body.String())
	}
	rec := autoDownloadCall(h, http.MethodGet, "/api/auto-download", "")
	for _, want := range []string{`"videos":false`, `"files":true`, `"limit_mb":25`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("after the save the body is %s, missing %s", rec.Body.String(), want)
		}
	}
}

// A limit that is not a size is refused in the field, not at the next download.
func TestAutoDownloadRefusesALimitThatIsNotOne(t *testing.T) {
	h := autoDownloadServer(t)
	for _, body := range []string{
		`{"photos":true,"videos":true,"files":false,"voice":true,"limit_mb":0}`,
		`{"photos":true,"videos":true,"files":false,"voice":true,"limit_mb":-5}`,
		`{"photos":true,"videos":true,"files":false,"voice":true,"limit_mb":5000}`,
	} {
		if rec := autoDownloadCall(h, http.MethodPost, "/api/auto-download", body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", body, rec.Code)
		}
	}
	if rec := autoDownloadCall(h, http.MethodPost, "/api/auto-download", `{"limit_mb":`); rec.Code != http.StatusBadRequest {
		t.Errorf("a broken body: got %d, want 400", rec.Code)
	}
}
