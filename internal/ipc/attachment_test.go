package ipc

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/server"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestAttachmentPreviewOverNativePipe(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	var fixture bytes.Buffer
	if err := jpeg.Encode(&fixture, image.NewRGBA(image.Rect(0, 0, 2, 2)), nil); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "cached-thumbnail.mp4") // Old paths used the full document's extension.
	if err := os.WriteFile(path, fixture.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	for _, m := range []store.Message{
		{PeerKey: "user:1", MsgID: 1, MediaKind: "video", MediaJSON: `{"kind":"video","doc_id":31,"thumb_type":"x","mime":"video/mp4"}`},
		{PeerKey: "user:1", MsgID: 2, MediaKind: "file", MediaJSON: `{"kind":"file","doc_id":32,"mime":"application/pdf","name":"notes.pdf"}`},
		{PeerKey: "user:1", MsgID: 3, MediaKind: "photo", MediaJSON: `{"kind":"photo","doc_id":33,"mime":"image/jpeg","name":"picture.jpg"}`},
	} {
		if err := st.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetMediaPath("user:1:1:thumb", path, "video/mp4", int64(fixture.Len())); err != nil {
		t.Fatal(err)
	}
	hub := tg.NewHub()
	mgr := tg.New(dir, config.Config{}, st, hub) // No Telegram login or network.
	srv := server.New(config.Config{}, dir, st, mgr, hub, nil)
	input := strings.NewReader(
		"{\"id\":1,\"method\":\"GET\",\"path\":\"/api/media-b64?peer=user%3A1&id=1&thumb=1\"}\n" +
			"{\"id\":2,\"method\":\"GET\",\"path\":\"/api/media-b64?peer=user%3A1&id=2&thumb=1\"}\n" +
			"{\"id\":3,\"method\":\"GET\",\"path\":\"/api/media-b64?peer=user%3A1&id=3&thumb=1\"}\n",
	)
	var out bytes.Buffer
	if err := Serve(srv.Handler(), hub, input, &out); err != nil {
		t.Fatal(err)
	}
	var replies = make(map[int64]Response)
	for _, line := range bytes.Split(bytes.TrimSpace(out.Bytes()), []byte("\n")) {
		var reply Response
		if err := json.Unmarshal(line, &reply); err != nil {
			t.Fatal(err)
		}
		replies[reply.ID] = reply
	}
	var preview struct {
		MIME string `json:"mime"`
		Data string `json:"data"`
	}
	if r := replies[1]; r.Status != http.StatusOK || json.Unmarshal(r.Body, &preview) != nil ||
		preview.MIME != "image/jpeg" || preview.Data != base64.StdEncoding.EncodeToString(fixture.Bytes()) {
		t.Fatalf("cached thumbnail: %+v, preview %+v", r, preview)
	}
	if r := replies[2]; r.Status != http.StatusNotFound || r.Error != tg.ErrNoMediaThumbnail.Error() {
		t.Fatalf("document without preview: %+v", r)
	}
	if r := replies[3]; r.Status != http.StatusNotFound || !strings.Contains(r.Error, "not connected") {
		t.Fatalf("uncached image without Telegram: %+v", r)
	}
}
