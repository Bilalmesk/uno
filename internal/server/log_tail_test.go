package server

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLogTailBounded(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []int{1, 250} {
		body := strings.Repeat("oversized", 40000) + "\n" + strings.Repeat("line\n", n)
		if err := os.WriteFile(filepath.Join(dir, "uno.log"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		(&Server{dir: dir}).handleLog(w, httptest.NewRequest("GET", "/api/log", nil))
		var reply struct {
			Lines []string `json:"lines"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil || len(reply.Lines) != min(n, 200) || reply.Lines[0] != "line" {
			t.Fatalf("tail %d error %v", len(reply.Lines), err)
		}
	}
}
