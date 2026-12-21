// Command attachment is a disposable core fixture for the Windows shell's
// native attachment smoke test. It never connects to Telegram and is not
// compiled into the packaged client.
package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"hash"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"uno/internal/accountset"
	"uno/internal/ipc"
	"uno/internal/tg"
)

const (
	scopeA    = "11001100110011001100110011001100"
	scopeB    = "22002200220022002200220022002200"
	profileB  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	proofPeer = "user:7"
	chunkSize = 2 << 20
	largeSize = (64 << 20) + 1
)

type fixture struct {
	mu         sync.Mutex
	dir, scope string
	stage      *staged
	next       int
	smallSent  bool
}

type staged struct {
	id, label, scope string
	bytes, chunks    int
	digest           hash.Hash
	stopped          chan struct{}
}

func write(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}

func (f *fixture) mark(name string, value any) {
	raw, err := json.Marshal(value)
	if err == nil {
		file := strings.TrimLeft(filepath.Clean("/"+name), `/\`) + ".json"
		err = os.WriteFile(filepath.Join(f.dir, file), raw, 0o600)
	}
	if err != nil {
		panic("cannot save synthetic attachment proof marker")
	}
}

func main() {
	dir := os.Getenv("UNO_STUB_DIR")
	if dir == "" {
		panic("attach the synthetic Windows fixture directory")
	}
	f := &fixture{dir: dir, scope: scopeA}
	f.mark("started", map[string]int{"pid": os.Getpid()})
	if err := ipc.Serve(f, tg.NewHub(), os.Stdin, os.Stdout); err != nil {
		os.Exit(1)
	}
}

func (f *fixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	scope, path := r.Header.Get(accountset.ScopeHeader), r.URL.Path
	if path != "/api/accounts/bootstrap" && scope != f.scope {
		f.mark("rejected-stale", map[string]string{"scope": scope, "path": path})
		write(w, http.StatusConflict, map[string]string{"error": "stale synthetic account scope"})
		return
	}
	switch path {
	case "/api/accounts/bootstrap":
		active := "primary"
		if f.scope == scopeB {
			active = profileB
		}
		f.mark("bootstrap-"+f.scope[:2], map[string]string{"scope": f.scope})
		write(w, 200, accountset.Snapshot{Active: active, Scope: f.scope, Profiles: []accountset.Profile{
			{ID: "primary", Label: "First fixture profile"}, {ID: profileB, Label: "Second fixture profile"},
		}})
	case "/api/accounts/select":
		var selected struct{ ID string }
		if json.NewDecoder(r.Body).Decode(&selected) != nil || selected.ID != profileB || f.scope != scopeA || f.stage != nil {
			f.fail(w, "unexpected synthetic account switch")
			return
		}
		f.scope = scopeB
		f.mark("switched", map[string]string{"old": scopeA, "current": scopeB})
		write(w, 200, map[string]bool{"reload": true})
	case "/api/state":
		id, name := 1, "First fixture profile"
		if f.scope == scopeB {
			id, name = 2, "Second fixture profile"
		}
		write(w, 200, map[string]any{"state": "ready", "configured": true, "has_api_id": true,
			"self": map[string]any{"id": id, "first_name": name}})
		f.mark("state-"+f.scope[:2], map[string]string{"scope": scope})
	case "/api/dialogs":
		peer := map[string]any{"id": 7, "kind": "user", "key": proofPeer, "title": "Attachment Fixture Chat"}
		write(w, 200, map[string]any{"dialogs": []any{
			map[string]any{"peer": peer, "dialog": map[string]any{"peer_key": proofPeer, "top_message": 1}},
		}})
		f.mark("dialogs-"+f.scope[:2], map[string]string{"scope": scope})
	case "/api/avatar-b64":
		// At startup only rendering the fixture chat row hydrates this
		// avatar. A dialogs request alone does not prove it appeared.
		if r.URL.Query().Get("peer") == proofPeer {
			f.mark("chat-rendered-"+f.scope[:2], map[string]string{"scope": scope, "peer": proofPeer})
		}
		write(w, 200, map[string]bool{"ok": true}) // keep the fixture's initials
	case "/api/messages":
		if r.URL.Query().Get("peer") == proofPeer {
			f.mark("chat-opened-"+f.scope[:2], map[string]string{"scope": scope, "peer": proofPeer})
		}
		write(w, 200, map[string]any{"messages": []any{
			map[string]any{"peer_key": proofPeer, "sender_key": proofPeer, "msg_id": 1, "text": "Synthetic only", "ts": 1700000000},
		}})
	case "/api/upload-b64":
		var file struct {
			Peer, Filename string
			Data           string `json:"data_b64"`
		}
		if json.NewDecoder(r.Body).Decode(&file) != nil || file.Peer != proofPeer ||
			file.Filename != "fixture-small.bin" || file.Data != "U01BTEw=" || scope != scopeA || f.smallSent {
			f.fail(w, "wrong bytes, route or ownership for small file")
			return
		}
		f.smallSent = true
		f.mark("small", map[string]string{"scope": scope})
		write(w, 200, map[string]any{"message": nil})
	case "/api/large-upload/begin":
		var req struct {
			Name, Peer string
			Size       int
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Peer != proofPeer || req.Size != largeSize || f.stage != nil {
			f.fail(w, "invalid or concurrent synthetic stage")
			return
		}
		var label string
		switch {
		case req.Name == "fixture-large.bin" && scope == scopeA:
			label = "large"
		case req.Name == "fixture-cancel.bin" && scope == scopeA:
			label = "cancel"
		case req.Name == "fixture-quit.bin" && scope == scopeB:
			label = "quit"
		default:
			f.fail(w, "unexpected stage name or stale account")
			return
		}
		f.next++
		token := make([]byte, 16)
		token[0] = byte(f.next)
		f.stage = &staged{id: hex.EncodeToString(token), label: label, scope: scope, digest: sha256.New(), stopped: make(chan struct{})}
		write(w, 200, map[string]any{"id": f.stage.id, "chunk_bytes": chunkSize})
	case "/api/large-upload/chunk":
		var data struct {
			ID     string
			Offset int
			Base64 string `json:"data_b64"`
		}
		stage := f.stage
		body, err := io.ReadAll(io.LimitReader(r.Body, 3<<20))
		if err != nil || len(body) >= 3<<20 || json.Unmarshal(body, &data) != nil || stage == nil || stage.scope != scope ||
			stage.id != data.ID || stage.bytes != data.Offset {
			f.fail(w, "oversize, malformed, stale, or out-of-order frame")
			return
		}
		raw, err := base64.StdEncoding.Strict().DecodeString(data.Base64)
		if err != nil || len(raw) != min(chunkSize, largeSize-stage.bytes) || len(raw) == 0 {
			f.fail(w, "wrong staged chunk length")
			return
		}
		_, _ = stage.digest.Write(raw)
		stage.bytes += len(raw)
		stage.chunks++
		if stage.label != "large" {
			if stage.chunks != 1 {
				f.fail(w, "canceled case continued preparing")
				return
			}
			f.mark(stage.label+"-chunk", map[string]any{"scope": scope, "received": stage.bytes})
			// Keep the first chunk outstanding while the person cancels or the
			// shell quits. Other native pipe routes are still allowed in.
			received := stage.bytes
			f.mu.Unlock()
			select {
			case <-stage.stopped:
				write(w, 200, map[string]int{"received": received})
			case <-r.Context().Done():
			}
			f.mu.Lock()
			return
		}
		write(w, 200, map[string]int{"received": stage.bytes})
	case "/api/large-upload/send", "/api/large-upload/cancel":
		var req struct{ ID string }
		stage := f.stage
		if json.NewDecoder(r.Body).Decode(&req) != nil || stage == nil || req.ID != stage.id || stage.scope != scope {
			f.fail(w, "wrong or duplicate final stage request")
			return
		}
		if path == "/api/large-upload/send" {
			if stage.label != "large" || stage.bytes != largeSize || stage.chunks != 33 {
				f.fail(w, "unexpected or incomplete final send")
				return
			}
			f.mark("completed", map[string]any{"scope": scope, "size": stage.bytes, "chunks": stage.chunks,
				"sha256": hex.EncodeToString(stage.digest.Sum(nil))})
			f.stage = nil
			write(w, 200, map[string]any{"message": map[string]any{
				"peer_key": proofPeer, "msg_id": 2, "out": true, "text": "Synthetic file", "ts": 1700000001,
			}})
			return
		}
		if stage.label != "cancel" || stage.chunks != 1 {
			f.fail(w, "explicit cancellation did not discard a staged first chunk")
			return
		}
		f.mark("canceled", map[string]string{"scope": scope})
		close(stage.stopped)
		f.stage = nil
		write(w, 200, map[string]bool{"ok": true})
	default:
		write(w, 200, map[string]bool{"ok": true})
	}
}

func (f *fixture) fail(w http.ResponseWriter, message string) {
	f.mark("failed", map[string]string{"reason": message})
	write(w, 400, map[string]string{"error": message})
}
