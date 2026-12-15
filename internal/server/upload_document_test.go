package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"testing"

	"uno/internal/store"
)

func TestUploadRoutesRetainTheReviewedFileAndMode(t *testing.T) {
	const name = "test-original.png"
	const contentType = "image/png"
	const caption = "Original attachment — reviewed."
	const peer = "user:123"
	fixture := []byte{0x89, 'P', 'N', 'G', 0, 0xff, 0x10, 0xab}
	for _, wire := range []string{"multipart", "json"} {
		for _, choice := range []string{"omitted", "false", "true", "invalid"} {
			t.Run(wire+"/"+choice, func(t *testing.T) {
				calls := 0
				s := &Server{dir: t.TempDir(), sendFile: func(_ context.Context, gotPeer, path, gotName, gotMime, gotCaption string, gotAsDocument bool) (store.Message, error) {
					calls++
					data, err := os.ReadFile(path)
					if err != nil || !bytes.Equal(data, fixture) {
						t.Errorf("staged bytes = %x, err %v; want %x", data, err, fixture)
					}
					if gotPeer != peer || gotName != name || gotMime != contentType || gotCaption != caption ||
						gotAsDocument != (choice == "true") {
						t.Errorf("unexpected send: peer %q, name %q, mime %q, caption %q, document %v",
							gotPeer, gotName, gotMime, gotCaption, gotAsDocument)
					}
					return store.Message{PeerKey: peer, MsgID: 1, Text: gotCaption}, nil
				}}
				out := httptest.NewRecorder()
				if wire == "multipart" {
					var body bytes.Buffer
					w := multipart.NewWriter(&body)
					for key, value := range map[string]string{"peer": peer, "caption": caption} {
						if err := w.WriteField(key, value); err != nil {
							t.Fatal(err)
						}
					}
					if choice != "omitted" {
						if err := w.WriteField("send_as_document", choice); err != nil {
							t.Fatal(err)
						}
					}
					h := textproto.MIMEHeader{}
					h.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": "file", "filename": name}))
					h.Set("Content-Type", contentType)
					part, err := w.CreatePart(h)
					if err != nil {
						t.Fatal(err)
					}
					if _, err := part.Write(fixture); err != nil {
						t.Fatal(err)
					}
					if err := w.Close(); err != nil {
						t.Fatal(err)
					}
					req := httptest.NewRequest(http.MethodPost, "/api/upload", &body)
					req.Header.Set("Content-Type", w.FormDataContentType())
					s.handleUpload(out, req)
				} else {
					fields := map[string]any{
						"peer": peer, "filename": name, "mime": contentType, "caption": caption,
						"data_b64": base64.StdEncoding.EncodeToString(fixture),
					}
					switch choice {
					case "false", "true":
						fields["send_as_document"] = choice == "true"
					case "invalid":
						fields["send_as_document"] = "true"
					}
					encoded, err := json.Marshal(fields)
					if err != nil {
						t.Fatal(err)
					}
					req := httptest.NewRequest(http.MethodPost, "/api/upload-b64", bytes.NewReader(encoded))
					s.handleUploadBase64(out, req)
				}
				status, wantCalls := http.StatusOK, 1
				if choice == "invalid" {
					status, wantCalls = http.StatusBadRequest, 0
				}
				if out.Code != status || calls != wantCalls {
					t.Fatalf("status %d, calls %d, body %q", out.Code, calls, out.Body.String())
				}
			})
		}
	}
}
