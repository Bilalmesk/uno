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
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type request struct {
	ID   int64  `json:"id"`
	Path string `json:"path"`
}

func main() {
	dir := os.Getenv("UNO_STUB_DIR")
	if dir == "" {
		dir = os.TempDir()
	}
	now := time.Now().Unix()
	out := bufio.NewWriter(os.Stdout)
	send := func(id int64, body any) {
		raw, _ := json.Marshal(map[string]any{"id": id, "status": 200, "body": body})
		out.Write(raw)
		out.WriteByte('\n')
		out.Flush()
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		var r request
		if json.Unmarshal(scanner.Bytes(), &r) != nil {
			continue
		}
		switch strings.SplitN(r.Path, "?", 2)[0] {
		case "/api/state":
			send(r.ID, map[string]any{"state": "ready", "configured": true, "has_api_id": true,
				"device_name": "Uno Desktop",
				"self": map[string]any{"id": 1, "first_name": "Bilal", "last_name": "", "username": "Bilalmesk"}})
		case "/api/dialogs":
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
