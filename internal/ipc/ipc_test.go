package ipc

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"uno/internal/tg"
)

// collector stands in for the shell's end of the pipe. Serve writes responses
// to it from its own goroutine, so the test waits for the answer instead of
// racing it.
type collector struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *collector) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

// wait returns every complete response once at least want have arrived.
func (c *collector) wait(t *testing.T, want int) []Response {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		c.mu.Lock()
		text := c.buf.String()
		c.mu.Unlock()

		lines := strings.Split(text, "\n")
		var out []Response
		for _, line := range lines[:len(lines)-1] {
			var resp Response
			if json.Unmarshal([]byte(line), &resp) == nil {
				out = append(out, resp)
			}
		}
		if len(out) >= want {
			return out
		}
		if time.Now().After(deadline) {
			t.Fatalf("no reply within 20 seconds; the core wrote %q", text)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func start(t *testing.T, handler http.Handler) (io.WriteCloser, *collector) {
	t.Helper()
	return startWithLineLimit(t, handler, maxLine)
}

// startWithLineLimit runs a server whose request line ceiling is this test's
// own, so shrinking it cannot affect a server another test is running.
func startWithLineLimit(t *testing.T, handler http.Handler, lineLimit int) (io.WriteCloser, *collector) {
	t.Helper()
	inR, inW := io.Pipe()
	out := &collector{}
	go func() { _ = serveWithLineLimit(handler, tg.NewHub(), inR, out, lineLimit) }()
	t.Cleanup(func() { _ = inW.Close() })
	return inW, out
}

// A ten megabyte upload is an ordinary phone photo. It used to stop the reader
// with "token too long", which ended Serve and killed the core process, and the
// window then said the background process had stopped. The request must be
// answered, and the next request must still be taken afterwards.
func TestServeAnswersTenMegabyteRequestAndKeepsGoing(t *testing.T) {
	var seen int
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/upload-b64", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seen = len(body)
		_, _ = w.Write([]byte(`{"message":"sent"}`))
	})
	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":"ready"}`))
	})
	in, out := start(t, mux)

	payload := strings.Repeat("A", 10<<20)
	line := fmt.Sprintf(`{"id":1,"path":"/api/upload-b64","method":"POST","body":{"data_b64":%q}}`, payload)
	if _, err := io.WriteString(in, line+"\n"); err != nil {
		t.Fatalf("write big request: %v", err)
	}

	replies := out.wait(t, 1)
	if replies[0].ID != 1 {
		t.Fatalf("answer came back as id %d, want 1", replies[0].ID)
	}
	if replies[0].Status != http.StatusOK {
		t.Fatalf("big request answered %d (%s), want 200", replies[0].Status, replies[0].Error)
	}
	if seen < 10<<20 {
		t.Fatalf("the handler saw %d bytes of body, want at least %d", seen, 10<<20)
	}

	if _, err := io.WriteString(in, `{"id":2,"path":"/api/state"}`+"\n"); err != nil {
		t.Fatalf("write follow-up request: %v", err)
	}
	replies = out.wait(t, 2)
	if replies[1].ID != 2 {
		t.Fatalf("the follow-up answered id %d, want 2: the loop stopped after the big request", replies[1].ID)
	}
}

// Past the ceiling the request is refused with a sentence a person can act on,
// under the id the page is waiting on, and the reader carries on.
func TestServeRefusesOversizedLineAndKeepsGoing(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/upload-b64", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"message":"sent"}`))
	})
	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":"ready"}`))
	})
	in, out := startWithLineLimit(t, mux, 1<<20)

	payload := strings.Repeat("B", 2<<20)
	line := fmt.Sprintf(`{"id":1,"path":"/api/upload-b64","method":"POST","body":{"data_b64":%q}}`, payload)
	if _, err := io.WriteString(in, line+"\n"); err != nil {
		t.Fatalf("write oversized request: %v", err)
	}

	replies := out.wait(t, 1)
	if replies[0].Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized request answered %d (%s), want 413", replies[0].Status, replies[0].Error)
	}
	if replies[0].ID != 1 {
		t.Fatalf("the refusal came back as id %d, want 1: the page would wait forever", replies[0].ID)
	}
	if !strings.Contains(replies[0].Error, "too large") {
		t.Fatalf("refusal says %q, want it to say the file is too large", replies[0].Error)
	}

	if _, err := io.WriteString(in, `{"id":2,"path":"/api/state"}`+"\n"); err != nil {
		t.Fatalf("write follow-up request: %v", err)
	}
	if replies = out.wait(t, 2); replies[1].ID != 2 {
		t.Fatalf("the follow-up answered id %d, want 2: the loop stopped after the oversized line", replies[1].ID)
	}
}

// The last request before the shell closes the pipe has no trailing newline.
func TestServeHandlesFinalLineWithoutNewline(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":"ready"}`))
	})
	in, out := start(t, mux)
	if _, err := io.WriteString(in, `{"id":7,"path":"/api/state"}`); err != nil {
		t.Fatalf("write request: %v", err)
	}
	_ = in.Close()
	if replies := out.wait(t, 1); replies[0].ID != 7 {
		t.Fatalf("answered id %d, want 7", replies[0].ID)
	}
}

// A path nobody serves answers with plain text. That answer has to reach the
// page too, or the request sits unanswered and the window spins forever.
func TestServeAnswersUnservedPathWithPlainTextBody(t *testing.T) {
	in, out := start(t, http.NewServeMux())
	if _, err := io.WriteString(in, `{"id":3,"path":"/api/nope"}`+"\n"); err != nil {
		t.Fatalf("write request: %v", err)
	}
	replies := out.wait(t, 1)
	if replies[0].ID != 3 {
		t.Fatalf("answered id %d, want 3", replies[0].ID)
	}
	if replies[0].Status != http.StatusNotFound {
		t.Fatalf("answered %d, want 404", replies[0].Status)
	}
	if !json.Valid(replies[0].Body) {
		t.Fatalf("body %q is not valid JSON, so the page could not read it", string(replies[0].Body))
	}
}

func TestScopeOnOversizedLine(t *testing.T) {
	got := scopeFromHead([]byte(`{"id":3,"account_scope":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","body":"truncated`))
	if got != "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" {
		t.Fatalf("scope from oversized upload = %q", got)
	}
	if got := scopeFromHead([]byte(`{"id":3,"body":"not scoped`)); got != "" {
		t.Fatalf("invented scope %q", got)
	}
}
