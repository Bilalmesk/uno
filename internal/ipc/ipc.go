// Package ipc lets the shell drive the core without a network socket.
//
// The core reads one JSON request per line on stdin and writes one JSON
// response per line on stdout. Requests are the same paths the HTTP API used,
// so there is exactly one implementation of every action: this package turns a
// line into an *http.Request, runs it through the real handler, and captures the
// response. Events are pushed on the same stream with an "event" field.
package ipc

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"sync"
	"time"

	"uno/internal/tg"
)

// Request is one line from the shell.
type Request struct {
	ID     int64           `json:"id"`
	Path   string          `json:"path"`
	Method string          `json:"method,omitempty"`
	Body   json.RawMessage `json:"body,omitempty"`
}

// Response is one line back to the shell.
type Response struct {
	ID     int64           `json:"id"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body,omitempty"`
	Error  string          `json:"error,omitempty"`
}

// Event is a pushed update, shaped like the old server-sent events.
type Event struct {
	Event string `json:"event"`
	Data  any    `json:"data"`
}

// methodOf is the request's method with GET as the default.
func methodOf(req Request) string {
	if req.Method == "" {
		return http.MethodGet
	}
	return req.Method
}

// Serve runs the loop until in is closed.
func Serve(handler http.Handler, hub *tg.Hub, in io.Reader, out io.Writer) error {
	var writeMu sync.Mutex
	write := func(v any) error {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		_, err = out.Write(append(raw, '\n'))
		return err
	}

	ch, cancel := hub.Subscribe()
	defer cancel()
	go func() {
		for ev := range ch {
			_ = write(Event{Event: ev.Type, Data: ev.Data})
		}
	}()

	// Requests run side by side, with a ceiling. One slow handler used to hold
	// the single loop and take /api/state with it, which is what "the core never
	// answers" looked like from the window. /api/state is served without waiting
	// for the ceiling at all: the state of the app must always be answerable.
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	defer wg.Wait()

	handle := func(req Request) {
		defer wg.Done()
		started := time.Now()
		log.Printf("ipc: request id=%d %s %s", req.ID, methodOf(req), req.Path)
		defer func() {
			log.Printf("ipc: reply   id=%d %s %s in %s", req.ID, methodOf(req), req.Path, time.Since(started).Round(time.Millisecond))
		}()
		method := methodOf(req)
		var body io.Reader
		if len(req.Body) > 0 {
			body = bytes.NewReader(req.Body)
		}
		httpReq, err := http.NewRequest(method, "http://ipc"+req.Path, body)
		if err != nil {
			_ = write(Response{ID: req.ID, Status: 400, Error: err.Error()})
			return
		}
		httpReq.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		// One bad request must not take the whole app down: a panic here used
		// to escape and kill the core, which the user saw as a dead window.
		func() {
			defer func() {
				if r := recover(); r != nil {
					log.Printf("uno: panic handling %s: %v", req.Path, r)
					rec = httptest.NewRecorder()
					rec.Code = http.StatusInternalServerError
					payload, _ := json.Marshal(map[string]string{"error": "Uno hit an internal error handling that request."})
					rec.Body.Write(payload)
				}
			}()
			handler.ServeHTTP(rec, httpReq)
		}()

		resp := Response{ID: req.ID, Status: rec.Code, Body: json.RawMessage(rec.Body.Bytes())}
		if rec.Code >= 400 {
			var payload struct {
				Error string `json:"error"`
			}
			if json.Unmarshal(rec.Body.Bytes(), &payload) == nil && payload.Error != "" {
				resp.Error = payload.Error
			}
		}
		_ = write(resp)
	}

	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var req Request
		if err := json.Unmarshal(line, &req); err != nil {
			_ = write(Response{Status: 400, Error: "malformed request: " + err.Error()})
			continue
		}
		if req.Path == "/api/state" {
			wg.Add(1)
			go handle(req)
			continue
		}
		select {
		case sem <- struct{}{}:
			wg.Add(1)
			go func(req Request) {
				defer func() { <-sem }()
				handle(req)
			}(req)
		default:
			log.Printf("ipc: refused id=%d %s: eight requests already running", req.ID, req.Path)
			_ = write(Response{ID: req.ID, Status: 503, Error: "Uno is busy with something else; try again in a moment."})
		}
	}
	return scanner.Err()
}
