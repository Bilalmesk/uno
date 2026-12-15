package ipc

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"uno/internal/tg"
)

// serve starts Serve over two pipes and returns the request side and a channel
// of decoded responses.
func serve(t *testing.T, handler http.Handler) (io.WriteCloser, <-chan Response, <-chan error) {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan error, 1)
	go func() {
		err := Serve(handler, tg.NewHub(), inR, outW)
		_ = outW.Close()
		done <- err
	}()
	replies := make(chan Response, 16)
	go func() {
		sc := bufio.NewScanner(outR)
		sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
		for sc.Scan() {
			var resp Response
			if json.Unmarshal(sc.Bytes(), &resp) == nil && resp.ID != 0 {
				replies <- resp
			}
		}
		close(replies)
	}()
	t.Cleanup(func() { _ = inW.Close() })
	return inW, replies, done
}

func next(t *testing.T, replies <-chan Response) Response {
	t.Helper()
	select {
	case r, ok := <-replies:
		if !ok {
			t.Fatal("the reply stream closed")
		}
		return r
	case <-time.After(20 * time.Second):
		t.Fatal("no reply within 20 seconds")
	}
	return Response{}
}

// A ten megabyte upload is an ordinary phone photo. It used to stop the reader
// with "token too long", which ended Serve and killed the core process; the
// window then said the background process had stopped. The request must be
// answered, and the loop must still take the next request afterwards.
func TestServeAnswersTenMegabyteRequestAndKeepsGoing(t *testing.T) {
	var seen int
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/upload-b64", func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seen = len(body)
		_, _ = w.Write([]byte(`{"message":"sent"}`))
	})
	in, replies, _ := serve(t, mux)

	payload := strings.Repeat("A", 10<<20)
	line := fmt.Sprintf(`{"id":1,"path":"/api/upload-b64","method":"POST","body":{"data_b64":%q}}`, payload)
	if _, err := io.WriteString(in, line+"\n"); err != nil {
		t.Fatalf("write big request: %v", err)
	}
	resp := next(t, replies)
	if resp.Status != http.StatusOK {
		t.Fatalf("big request answered %d (%s), want 200", resp.Status, resp.Error)
	}
	if seen < 10<<20 {
		t.Fatalf("handler saw %d bytes of body, want at least %d", seen, 10<<20)
	}

	if _, err := io.WriteString(in, `{"id":2,"path":"/api/state"}`+"\n"); err != nil {
		t.Fatalf("write follow-up request: %v", err)
	}
	if resp := next(t, replies); resp.ID != 2 {
		t.Fatalf("follow-up answered id %d, want 2", resp.ID)
	}
}

// Past the ceiling the request is refused with a sentence a person can act on,
// and the reader carries on: the core never exits over one oversized line.
func TestServeRefusesOversizedLineAndKeepsGoing(t *testing.T) {
	old := maxLine
	maxLine = 1 << 20
	t.Cleanup(func() { maxLine = old })

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/upload-b64", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"message":"sent"}`))
	})
	in, replies, _ := serve(t, mux)

	payload := strings.Repeat("B", 2<<20)
	line := fmt.Sprintf(`{"id":1,"path":"/api/upload-b64","method":"POST","body":{"data_b64":%q}}`, payload)
	if _, err := io.WriteString(in, line+"\n"); err != nil {
		t.Fatalf("write oversized request: %v", err)
	}
	resp := next(t, replies)
	if resp.Status != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized request answered %d (%s), want 413", resp.Status, resp.Error)
	}
	if !strings.Contains(resp.Error, "too large") {
		t.Fatalf("refusal says %q, want it to say the file is too large", resp.Error)
	}

	if _, err := io.WriteString(in, `{"id":2,"path":"/api/state"}`+"\n"); err != nil {
		t.Fatalf("write follow-up request: %v", err)
	}
	if resp := next(t, replies); resp.ID != 2 {
		t.Fatalf("follow-up answered id %d, want 2", resp.ID)
	}
}

// The last request before the shell closes the pipe has no trailing newline.
func TestServeHandlesFinalLineWithoutNewline(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"state":"ready"}`))
	})
	in, replies, _ := serve(t, mux)
	if _, err := io.WriteString(in, `{"id":7,"path":"/api/state"}`); err != nil {
		t.Fatalf("write request: %v", err)
	}
	_ = in.Close()
	if resp := next(t, replies); resp.ID != 7 {
		t.Fatalf("answered id %d, want 7", resp.ID)
	}
}
