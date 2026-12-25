// Command stub stands in for the core so CI can drive the real shell over the
// real pipe with real picture bytes. The browser tests load the page over
// HTTP, which is the one path the packaged app never takes: that is how a
// broken picture route passed every test for weeks.
package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type request struct {
	ID   int64           `json:"id"`
	Path string          `json:"path"`
	Body json.RawMessage `json:"body"`
	Scope string          `json:"account_scope"`
}

func main() {
	dir := os.Getenv("UNO_STUB_DIR")
	if dir == "" {
		dir = os.TempDir()
	}
	now := time.Now().Unix()
	out := bufio.NewWriter(os.Stdout)
	replyScope := ""
	reply := func(id int64, status int, body any) {
		raw, _ := json.Marshal(map[string]any{"id": id, "status": status, "body": body, "account_scope": replyScope})
		out.Write(raw)
		out.WriteByte('\n')
		out.Flush()
	}
	send := func(id int64, body any) { reply(id, 200, body) }
	callProbe := os.Getenv("UNO_STUB_CALL_PROBE") == "1"
	dials := 0
	const fixtureScope = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	fixtureAccount, fixtureCalls := int64(99), os.Getenv("UNO_STUB_LAYOUT_PROBE") != "1"
	fixtureState := func() map[string]any {
		return map[string]any{"state": "ready", "configured": true, "has_api_id": true,
			"device_name": "Uno Desktop", "self": map[string]any{"id": fixtureAccount, "first_name": "Fixture"},
			"caps": map[string]bool{"outgoing_calls": fixtureCalls}}
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		var r request
		if json.Unmarshal(scanner.Bytes(), &r) != nil {
			continue
		}
		replyScope = r.Scope
		switch strings.SplitN(r.Path, "?", 2)[0] {
		case "/api/state":
			state := map[string]any{"state": "ready", "configured": true, "has_api_id": true,
				"device_name": "Uno Desktop",
				"self": map[string]any{"id": 1, "first_name": "Bilal", "last_name": "", "username": "Bilalmesk"}}
			if callProbe {
				state = fixtureState()
			}
			send(r.ID, state)
		case "/api/accounts/bootstrap":
			if !callProbe {
				send(r.ID, map[string]any{"ok": true})
				continue
			}
			// The page must negotiate the scope over the real pipe, rather
			// than the test writing accountView.snapshot into JavaScript.
			send(r.ID, map[string]any{"scope": fixtureScope, "active": "primary",
				"profiles": []map[string]string{{"id": "primary", "label": "Fixture"}}})
		case "/api/call-proof/state":
			// Synthetic core only: deliver scope-matched state transitions
			// through the same native reader and page event bridge as production.
			var body struct { Mode string `json:"mode"` }
			if !callProbe || r.Scope != fixtureScope || json.Unmarshal(r.Body, &body) != nil {
				reply(r.ID, 403, map[string]any{"error": "fixture refuses state change"})
				continue
			}
			switch body.Mode {
			case "held":
				fixtureAccount, fixtureCalls = 99, false
			case "ready":
				fixtureAccount, fixtureCalls = 99, true
			case "retired":
				fixtureAccount, fixtureCalls = 100, true
			default:
				reply(r.ID, 400, map[string]any{"error": "unknown fixture state"})
				continue
			}
			event, _ := json.Marshal(map[string]any{"event": "state", "data": fixtureState(), "account_scope": fixtureScope})
			out.Write(event)
			out.WriteByte('\n')
			out.Flush()
			send(r.ID, map[string]any{"ok": true})
		case "/api/call/camera-intent":
			var body struct {
				ID string `json:"id"`
				Peer string `json:"peer"`
				Account string `json:"account"`
				Video bool `json:"video"`
			}
			if !callProbe || r.Scope != fixtureScope || fixtureAccount != 99 || !fixtureCalls ||
				json.Unmarshal(r.Body, &body) != nil || len(body.ID) != 36 ||
				body.Account != "99" || body.Peer != "user:1" || !body.Video {
				reply(r.ID, 403, map[string]any{"error": "fixture refuses camera intent"})
				continue
			}
			send(r.ID, map[string]any{"camera_intent":true,"id":body.ID,"account":body.Account,"peer":body.Peer})
		case "/api/call":
			if !callProbe {
				reply(r.ID, 403, map[string]any{"error": "fixture refuses calls"})
				continue
			}
			var body struct {
				ID      string `json:"id"`
				Peer    string `json:"peer"`
				Account string `json:"account"`
				Offer   string `json:"offer"`
				Video   *bool  `json:"video"`
			}
			valid := json.Unmarshal(r.Body, &body) == nil && body.Video != nil
			video := valid && *body.Video
			dials++
			// Only fixed fixture assertions, never SDP, ICE, IDs or user data.
			// Always refuse; never contact Telegram or a remote peer.
			evidence, _ := json.Marshal(map[string]bool{
				"valid":        valid && r.Scope == fixtureScope && fixtureAccount == 99 && fixtureCalls && len(body.ID) == 36 && body.Peer == "user:1" && body.Account == "99",
				"video":        video,
				"audioOffer":   strings.Count(body.Offer, "m=audio ") == 1,
				"videoOffer":   strings.Count(body.Offer, "m=video ") == 1,
				"noCandidates": !strings.Contains(body.Offer, "a=candidate:"),
			})
			if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("call-probe-dial-%02d.json", dials)), evidence, 0o600); err != nil {
				reply(r.ID, 500, map[string]any{"error": "fixture could not record request"})
				continue
			}
			reply(r.ID, 403, map[string]any{"error": "synthetic call refusal"})
		case "/api/dialogs":
			if os.Getenv("UNO_STUB_LAYOUT_PROBE") == "1" {
				send(r.ID, map[string]any{"dialogs": dialogs(now), "chat_folders": map[string]any{"filters": []any{
					map[string]any{"id": 0},
					map[string]any{"id": 21, "title": "مجلد Uno 123 طويل", "emoticon": "📚", "include": []string{"user:1"}},
					map[string]any{"id": 22, "title": "Synthetic English Folder", "include": []string{"user:2"}},
					map[string]any{"id": 23, "title": "Fixture 3 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 24, "title": "Fixture 4 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 25, "title": "Fixture 5 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 26, "title": "Fixture 6 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 27, "title": "Fixture 7 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 28, "title": "Fixture 8 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 29, "title": "Fixture 9 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 30, "title": "Fixture 10 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 31, "title": "Fixture 11 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 32, "title": "Fixture 12 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 33, "title": "Fixture 13 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 34, "title": "Fixture 14 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 35, "title": "Fixture 15 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 36, "title": "Fixture 16 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 37, "title": "Fixture 17 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 38, "title": "Fixture 18 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 39, "title": "Fixture 19 مجلد", "include": []string{"user:2"}},
					map[string]any{"id": 40, "title": "Fixture 20 مجلد", "include": []string{"user:2"}},
				}}})
				continue
			}
			send(r.ID, map[string]any{"dialogs": dialogs(now)})
		case "/api/messages":
			mark(dir, "messages")
			send(r.ID, map[string]any{"messages": messages(now), "peers": peers(), "read_outbox": 0, "read_inbox": 0})
		case "/api/avatar-b64":
			mark(dir, "avatar")
			send(r.ID, map[string]any{"mime": "image/png", "data": picture()})
		case "/api/media-b64":
			mark(dir, "photo")
			send(r.ID, map[string]any{"mime": "image/png", "data": picture()})
		default:
			send(r.ID, map[string]any{"ok": true})
		}
	}
}

func mark(dir, what string) {
	_ = os.WriteFile(filepath.Join(dir, "asked-"+what+".txt"), []byte(time.Now().String()), 0o644)
}

// picture is a real image, made here, so the page has bytes it can decode.
func picture() string {
	img := image.NewRGBA(image.Rect(0, 0, 96, 96))
	for y := 0; y < 96; y++ {
		for x := 0; x < 96; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x * 2), G: uint8(y * 2), B: 200, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func peers() map[string]any {
	return map[string]any{
		"user:1": map[string]any{"key": "user:1", "kind": "user", "id": 1, "title": "Karim El Yaagoubi", "username": "karimel"},
		"user:2": map[string]any{"key": "user:2", "kind": "user", "id": 2, "title": "Youssef Bouziani", "username": "youssefb"},
	}
}

func dialogs(now int64) []any {
	return []any{
		map[string]any{"peer": map[string]any{"key": "user:1", "kind": "user", "id": 1, "title": "Karim El Yaagoubi"},
			"dialog": map[string]any{"peer_key": "user:1", "pinned": true, "unread": 0, "top_message": 11, "folder": 0, "order_ts": now - 60},
			"last":   map[string]any{"peer_key": "user:1", "msg_id": 11, "sender_key": "user:1", "ts": now - 60, "text": "send me the build when it finishes"}},
		map[string]any{"peer": map[string]any{"key": "user:2", "kind": "user", "id": 2, "title": "Youssef Bouziani"},
			"dialog": map[string]any{"peer_key": "user:2", "pinned": false, "unread": 1, "top_message": 12, "folder": 0, "order_ts": now - 120},
			"last":   map[string]any{"peer_key": "user:2", "msg_id": 12, "sender_key": "user:2", "ts": now - 120, "text": "did you see the palette"}},
	}
}

func messages(now int64) []any {
	return []any{
		map[string]any{"peer_key": "user:1", "msg_id": 10, "sender_key": "user:1", "ts": now - 600, "text": "hello"},
		map[string]any{"peer_key": "user:1", "msg_id": 11, "sender_key": "user:1", "ts": now - 60,
			"text": "", "media_kind": "photo", "media_json": "{}", "out": false},
	}
}
