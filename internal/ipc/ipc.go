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
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"time"

	"uno/internal/nativeexport"
	"uno/internal/tg"
)

// Request is one line from the shell.
type Request struct {
	ID          int64           `json:"id"`
	Path        string          `json:"path"`
	Method      string          `json:"method,omitempty"`
	Body        json.RawMessage `json:"body,omitempty"`
	Scope       string          `json:"account_scope,omitempty"`
	PickedVideo bool            `json:"picked_video,omitempty"`
}

// Response is one line back to the shell.
type Response struct {
	ID     int64           `json:"id"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body,omitempty"`
	Error  string          `json:"error,omitempty"`
	Scope  string          `json:"account_scope,omitempty"`
}

// Event is a pushed update, shaped like the old server-sent events.
type Event struct {
	Event string `json:"event"`
	Data  any    `json:"data"`
	Scope string `json:"account_scope,omitempty"`
}

// MaxFileSize is the largest file the interface hands to the core in one
// request. The shell's pipe carries a request as a single line, and an upload
// is base64 inside it, so this is what the line ceiling is sized for.
const MaxFileSize = 64 << 20

// maxLine is the most one request line may occupy. Base64 adds a third, plus
// the JSON around it.
const maxLine = 96 << 20

// errLineTooLong says a request line passed the ceiling and was dropped.
var errLineTooLong = errors.New("ipc: request line too long")

// readLine reads one newline-terminated line of at most max bytes. A longer
// line is swallowed to its end and reported, so the caller can answer it and
// carry on with the next request.
func readLine(r *bufio.Reader, max int) ([]byte, error) {
	var buf []byte
	for {
		chunk, err := r.ReadSlice('\n')
		if len(buf)+len(chunk) > max {
			// Keep the head of the line: it carries the request id, and the page
			// is waiting for an answer under that id. Without it the window would
			// sit on a spinner forever.
			head := buf
			if len(head) > 4096 {
				head = head[:4096]
			}
			for err == bufio.ErrBufferFull {
				_, err = r.ReadSlice('\n')
			}
			return head, errLineTooLong
		}
		buf = append(buf, chunk...)
		if err == bufio.ErrBufferFull {
			continue
		}
		if err == io.EOF {
			if len(buf) == 0 {
				return nil, io.EOF
			}
			return buf, nil
		}
		return buf, err
	}
}

// idFromHead digs the request id out of the start of a line that was too long
// to parse, so the answer can still be matched to the request that is waiting.
func idFromHead(head []byte) int64 {
	const marker = `"id":`
	i := bytes.Index(head, []byte(marker))
	if i < 0 {
		return 0
	}
	rest := head[i+len(marker):]
	end := 0
	for end < len(rest) && rest[end] >= '0' && rest[end] <= '9' {
		end++
	}
	if end == 0 {
		return 0
	}
	id, err := strconv.ParseInt(string(rest[:end]), 10, 64)
	if err != nil {
		return 0
	}
	return id
}

// scopeFromHead retains the originating profile even if the upload line is
// rejected before the rest of its JSON could be parsed.
func scopeFromHead(head []byte) string {
	const key = `"account_scope":`
	i := bytes.Index(head, []byte(key))
	if i < 0 {
		return ""
	}
	var scope string
	if json.NewDecoder(bytes.NewReader(head[i+len(key):])).Decode(&scope) != nil || len(scope) > 64 {
		return ""
	}
	return scope
}

// humanSize is a size a person can read.
func humanSize(n int) string {
	if n >= 1<<20 {
		return fmt.Sprintf("%d MB", n>>20)
	}
	if n >= 1<<10 {
		return fmt.Sprintf("%d KB", n>>10)
	}
	return fmt.Sprintf("%d bytes", n)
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
	return serveWithLineLimit(handler, hub, in, out, maxLine)
}

// serveWithLineLimit is Serve with the request line ceiling named, so a test
// can run a small one on its own server. A package-level variable would be
// written by that test while another test's server was reading it.
func serveWithLineLimit(handler http.Handler, hub *tg.Hub, in io.Reader, out io.Writer, lineLimit int) error {
	var writeMu sync.Mutex
	writeLive := func(ctx context.Context, v any) error {
		raw, err := json.Marshal(v)
		if err != nil {
			return err
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		// A reply can overtake a queued sample. Recheck under the write
		// lock, so its retired observer cannot append a late event.
		if ctx.Err() != nil {
			return nil
		}
		_, err = out.Write(append(raw, '\n'))
		return err
	}

	write := func(v any) error { return writeLive(context.Background(), v) }
	// One private mailbox per pipe, not the shared event hub. The single
	// native upload slot serializes producers. Supersede stale samples when
	// the shell is slow rather than blocking the uploader or queuing bytes.
	type sample struct {
		event Event
		ctx   context.Context
	}
	progress := make(chan sample, 1)
	ch, cancel := hub.Subscribe()
	defer cancel()
	go func() {
		for {
			select {
			case ev, ok := <-ch:
				if !ok {
					return
				}
				_ = write(Event{Event: ev.Type, Data: ev.Data, Scope: ev.Scope})
			case update := <-progress:
				_ = writeLive(update.ctx, update.event)
			}
		}
	}()

	// Requests run side by side, with a ceiling. One slow handler used to hold
	// the single loop and take /api/state with it, which is what "the core never
	// answers" looked like from the window. /api/state is served without waiting
	// for the ceiling at all: the state of the app must always be answerable.
	sem := make(chan struct{}, 8)
	// User-confirmed uploads have one independent slot. Avatar, history and
	// thumbnail reads can occupy all normal slots, but must not prevent an
	// explicit send from ever reaching its account-scoped handler.
	uploads := make(chan struct{}, 1)
	videoSaves := make(chan struct{}, 1)
	var wg sync.WaitGroup
	defer wg.Wait()

	handle := func(req Request) {
		defer wg.Done()
		started := time.Now()
		route, _, _ := strings.Cut(req.Path, "?")
		log.Printf("ipc: request id=%d %s %s", req.ID, methodOf(req), route)
		defer func() {
			log.Printf("ipc: reply   id=%d %s %s in %s", req.ID, methodOf(req), route, time.Since(started).Round(time.Millisecond))
		}()
		method := methodOf(req)
		var body io.Reader
		if len(req.Body) > 0 {
			body = bytes.NewReader(req.Body)
		}
		httpReq, err := http.NewRequest(method, "http://ipc"+req.Path, body)
		if err != nil {
			_ = write(Response{ID: req.ID, Scope: req.Scope, Status: 400, Error: "invalid request path"})
			return
		}
		if req.PickedVideo && req.Path == nativeexport.Path && method == http.MethodPost && req.Scope != "" {
			httpReq = httpReq.WithContext(nativeexport.WithPicker(httpReq.Context()))
		}
		var retireProgress context.CancelFunc
		if req.Path == "/api/upload-b64" && method == http.MethodPost && req.Scope != "" && req.ID > 0 && req.ID < 1<<53 {
			ctx, stop := context.WithCancel(httpReq.Context())
			retireProgress = stop
			id, scope := req.ID, req.Scope
			httpReq = httpReq.WithContext(tg.WithUploadReporter(ctx, func(p tg.UploadProgress) {
				if p.Stage != "uploading" && p.Stage != "confirming" {
					return
				}
				if ctx.Err() != nil || p.Total <= 0 || p.Total > MaxFileSize || p.Acked < 0 || p.Acked > p.Total {
					return
				}
				data := struct {
					RequestID int64 `json:"request_id"`
					tg.UploadProgress
				}{id, p}
				current := sample{Event{Event: "upload_progress", Data: data, Scope: scope}, ctx}
				select {
				case <-progress:
				default:
				}
				select {
				case progress <- current:
				default:
				}
			}))
		}
		httpReq.Header.Set("Content-Type", "application/json")
		httpReq.Header.Set("X-Uno-Account-Scope", req.Scope)
		rec := httptest.NewRecorder()
		// One bad request must not take the whole app down: a panic here used
		// to escape and kill the core, which the user saw as a dead window.
		func() {
			defer func() {
				if r := recover(); r != nil {
					log.Printf("uno: panic handling %s: %v", route, r)
					rec = httptest.NewRecorder()
					rec.Code = http.StatusInternalServerError
					payload, _ := json.Marshal(map[string]string{"error": "Uno hit an internal error handling that request."})
					rec.Body.Write(payload)
				}
			}()
			handler.ServeHTTP(rec, httpReq)
		}()

		if retireProgress != nil {
			retireProgress()
		}
		// A response body has to be valid JSON or the whole answer disappears:
		// json.Marshal refuses a RawMessage holding plain text, write fails, and
		// the page waits for an answer that never comes. A path nobody serves
		// answers with "404 page not found", so this is not hypothetical.
		payload := rec.Body.Bytes()
		if !json.Valid(payload) {
			if quoted, err := json.Marshal(string(payload)); err == nil {
				payload = quoted
			} else {
				payload = []byte(`""`)
			}
		}
		resp := Response{ID: req.ID, Scope: req.Scope, Status: rec.Code, Body: json.RawMessage(payload)}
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

	reader := bufio.NewReaderSize(in, 1<<20)
	for {
		line, err := readLine(reader, lineLimit)
		if err == errLineTooLong {
			// One oversized request is answered and dropped. It used to stop the
			// reader, which ended Serve and with it the core process: sending a
			// photo past about 6 MB killed the app.
			_ = write(Response{ID: idFromHead(line), Scope: scopeFromHead(line), Status: http.StatusRequestEntityTooLarge, Error: "That file is too large to send. Uno sends up to " + humanSize(MaxFileSize) + " at a time."})
			continue
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		var req Request
		if err := json.Unmarshal(line, &req); err != nil {
			_ = write(Response{Status: 400, Error: "malformed request: " + err.Error()})
			continue
		}
		if req.Path == "/api/state" || req.Path == "/api/accounts/bootstrap" {
			wg.Add(1)
			go handle(req)
			continue
		}
		route, _, _ := strings.Cut(req.Path, "?")
		isUpload := route == "/api/upload-b64" && methodOf(req) == http.MethodPost
		isVideoSave := req.PickedVideo && req.Path == nativeexport.Path && methodOf(req) == http.MethodPost
		slots := sem
		if isVideoSave {
			slots = videoSaves
		} else if isUpload {
			slots = uploads
		}
		select {
		case slots <- struct{}{}:
			wg.Add(1)
			go func(req Request, slot chan struct{}) {
				defer func() { <-slot }()
				handle(req)
			}(req, slots)
		default:
			if isVideoSave {
				_ = write(Response{ID: req.ID, Scope: req.Scope, Status: http.StatusConflict, Error: "Uno is already saving a video. Wait for it to finish."})
				continue
			}
			if isUpload {
				// This request never reached the handler or Telegram. The
				// account scope stays in the refusal for the pending page.
				log.Printf("ipc: refused id=%d %s: native upload already running", req.ID, route)
				const message = "Another upload is in progress. This file was not sent."
				body, _ := json.Marshal(map[string]any{"error": message, "code": "upload_busy", "not_sent": true})
				_ = write(Response{ID: req.ID, Scope: req.Scope, Status: http.StatusServiceUnavailable, Body: body, Error: message})
				continue
			}
			log.Printf("ipc: refused id=%d %s: eight requests already running", req.ID, route)
			_ = write(Response{ID: req.ID, Scope: req.Scope, Status: http.StatusServiceUnavailable, Error: "Uno is busy with something else; try again in a moment."})
		}
	}
}
