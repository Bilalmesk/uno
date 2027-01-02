package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"testing"
	"time"

	"uno/internal/diag"
	"uno/internal/store"
)

// fakeUploads is the send seam. The routes are driven through the real handlers
// and this records what actually arrived at the call, so a route that dropped
// the width, the peer or the caption fails here rather than passing a test of
// the decision function alone.
type fakeUploads struct {
	audio, video, files int

	peer, name, mime, caption string
	duration, width, height   int
	silent                    bool
	waveform                  []byte
	path                      string
	staged                    []byte

	generation         uint64
	recordedGeneration uint64
	recordedPeer       string
}

func (f *fakeUploads) SendAudio(_ context.Context, peerKey, path, name, mime, caption string, duration int, silent bool, waveform []byte) (store.Message, error) {
	f.audio++
	f.record(peerKey, path, name, mime, caption, duration, 0, 0, silent)
	f.waveform = waveform
	return store.Message{PeerKey: peerKey}, nil
}

func (f *fakeUploads) SendVideo(_ context.Context, peerKey, path, name, mime, caption string, duration, width, height int, silent bool) (store.Message, error) {
	f.video++
	f.record(peerKey, path, name, mime, caption, duration, width, height, silent)
	return store.Message{PeerKey: peerKey, MediaKind: "video"}, nil
}

func (f *fakeUploads) SendFile(_ context.Context, peerKey, path, name, mime, caption string, silent bool) (store.Message, error) {
	f.files++
	f.record(peerKey, path, name, mime, caption, 0, 0, 0, silent)
	return store.Message{PeerKey: peerKey, MediaKind: "document"}, nil
}

func (f *fakeUploads) SupportGeneration() uint64 { return f.generation }

func (f *fakeUploads) RecordSupport(generation uint64, _ diag.SupportOperation, peer string, _ int64, _ time.Duration, _ error) {
	f.recordedGeneration = generation
	f.recordedPeer = peer
}

func (f *fakeUploads) record(peer, path, name, mime, caption string, duration, width, height int, silent bool) {
	f.peer, f.path, f.name, f.mime, f.caption = peer, path, name, mime, caption
	f.duration, f.width, f.height, f.silent = duration, width, height, silent
	// The bytes the route actually staged, read while the handler still holds
	// the file: the temp copy is removed when it returns.
	if data, err := os.ReadFile(path); err == nil {
		f.staged = data
	}
}

func newUploadServer(t *testing.T) (*Server, *fakeUploads) {
	t.Helper()
	fake := &fakeUploads{generation: 7}
	return &Server{dir: t.TempDir(), uploads: fake}, fake
}

// multipartBody builds the body the composer posts, with the part's own content
// type so the route reads the mime the page meant rather than the default.
func multipartBody(t *testing.T, fields map[string]string, filename, mime string, data []byte) (*bytes.Buffer, string) {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for name, value := range fields {
		if err := writer.WriteField(name, value); err != nil {
			t.Fatalf("field %s: %v", name, err)
		}
	}
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", `form-data; name="file"; filename="`+filename+`"`)
	header.Set("Content-Type", mime)
	part, err := writer.CreatePart(header)
	if err != nil {
		t.Fatalf("file part: %v", err)
	}
	if _, err := part.Write(data); err != nil {
		t.Fatalf("write file: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	return &body, writer.FormDataContentType()
}

// The composer's route must reach the video call with the chat, the caption,
// the filename, the silent flag and the three numbers it was given, and stage
// exactly the bytes it was sent.
func TestHandleUploadSendsAVideoThroughTheVideoCall(t *testing.T) {
	srv, fake := newUploadServer(t)
	body, contentType := multipartBody(t, map[string]string{
		"peer": "user:1", "caption": "a caption", "silent": "1",
		"width": "640", "height": "360", "duration": "12",
	}, "clip.mp4", "video/mp4", []byte("synthetic video bytes"))
	req := httptest.NewRequest(http.MethodPost, "/api/upload", body)
	req.Header.Set("Content-Type", contentType)
	rec := httptest.NewRecorder()

	srv.handleUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if fake.video != 1 || fake.files != 0 || fake.audio != 0 {
		t.Fatalf("calls = video %d, file %d, audio %d; want exactly one video call", fake.video, fake.files, fake.audio)
	}
	if fake.peer != "user:1" || fake.caption != "a caption" || fake.name != "clip.mp4" {
		t.Fatalf("call = peer %q caption %q name %q", fake.peer, fake.caption, fake.name)
	}
	if fake.mime != "video/mp4" {
		t.Fatalf("mime = %q, want video/mp4", fake.mime)
	}
	if fake.duration != 12 || fake.width != 640 || fake.height != 360 {
		t.Fatalf("numbers = %ds %dx%d, want 12s 640x360", fake.duration, fake.width, fake.height)
	}
	if !fake.silent {
		t.Fatal("the silent flag did not reach the send")
	}
	if string(fake.staged) != "synthetic video bytes" {
		t.Fatalf("staged %q, want the exact bytes that were posted", fake.staged)
	}
	// The account the upload was admitted under is the one recorded with the
	// outcome, which is what holds the old account through the send.
	if fake.recordedGeneration != 7 || fake.recordedPeer != "user:1" {
		t.Fatalf("recorded generation %d peer %q, want 7 and user:1", fake.recordedGeneration, fake.recordedPeer)
	}
}

// The same route keeps every other document a document. This is the blast
// radius of the video fix and it is asserted through the handler, not around it.
func TestHandleUploadKeepsADocumentADocument(t *testing.T) {
	srv, fake := newUploadServer(t)
	body, contentType := multipartBody(t, map[string]string{"peer": "user:2", "caption": ""},
		"notes.txt", "text/plain", []byte("plain text"))
	req := httptest.NewRequest(http.MethodPost, "/api/upload", body)
	req.Header.Set("Content-Type", contentType)

	srv.handleUpload(httptest.NewRecorder(), req)

	if fake.files != 1 || fake.video != 0 || fake.audio != 0 {
		t.Fatalf("calls = video %d, file %d, audio %d; want exactly one file call", fake.video, fake.files, fake.audio)
	}
	if fake.peer != "user:2" || fake.mime != "text/plain" {
		t.Fatalf("call = peer %q mime %q", fake.peer, fake.mime)
	}
}

// A recording still goes to the audio call with its duration.
func TestHandleUploadSendsAudioThroughTheAudioCall(t *testing.T) {
	srv, fake := newUploadServer(t)
	body, contentType := multipartBody(t, map[string]string{
		"peer": "user:3", "audio": "1", "duration": "200",
	}, "voice.ogg", "audio/ogg", []byte("opus bytes"))
	req := httptest.NewRequest(http.MethodPost, "/api/upload", body)
	req.Header.Set("Content-Type", contentType)

	srv.handleUpload(httptest.NewRecorder(), req)

	if fake.audio != 1 || fake.video != 0 || fake.files != 0 {
		t.Fatalf("calls = video %d, file %d, audio %d; want exactly one audio call", fake.video, fake.files, fake.audio)
	}
	if fake.duration != 200 {
		t.Fatalf("duration = %d, want 200", fake.duration)
	}
}

// The shell's pipe is a second entry point to the same decision. It is driven
// here as real JSON through the real handler, because a video that is a video
// one way and an animation the other is the same bug again.
func TestHandleUploadBase64SendsAVideoThroughTheVideoCall(t *testing.T) {
	srv, fake := newUploadServer(t)
	payload := []byte("piped video bytes")
	body, err := json.Marshal(map[string]any{
		"peer": "user:4", "caption": "piped", "filename": "clip.mp4", "mime": "video/mp4",
		"data_b64": base64.StdEncoding.EncodeToString(payload),
		"width":    1280, "height": 720, "duration": 30, "silent": true,
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/upload-b64", bytes.NewReader(body))
	rec := httptest.NewRecorder()

	srv.handleUploadBase64(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if fake.video != 1 || fake.files != 0 || fake.audio != 0 {
		t.Fatalf("calls = video %d, file %d, audio %d; want exactly one video call", fake.video, fake.files, fake.audio)
	}
	if fake.peer != "user:4" || fake.caption != "piped" || fake.name != "clip.mp4" {
		t.Fatalf("call = peer %q caption %q name %q", fake.peer, fake.caption, fake.name)
	}
	if fake.duration != 30 || fake.width != 1280 || fake.height != 720 {
		t.Fatalf("numbers = %ds %dx%d, want 30s 1280x720", fake.duration, fake.width, fake.height)
	}
	if !fake.silent {
		t.Fatal("the silent flag did not reach the send on the pipe")
	}
	if !bytes.Equal(fake.staged, payload) {
		t.Fatalf("staged %q, want the decoded payload", fake.staged)
	}
}

// A pipe request that says nothing about the size is a video with no numbers,
// which the uploader sends as a file. It must not fall back to the plain-file
// call, or the mime guess is back.
func TestHandleUploadBase64KeepsAnUnmeasuredVideoOnTheVideoCall(t *testing.T) {
	srv, fake := newUploadServer(t)
	body, err := json.Marshal(map[string]any{
		"peer": "user:5", "filename": "clip.mp4", "mime": "video/mp4",
		"data_b64": base64.StdEncoding.EncodeToString([]byte("no numbers")),
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/upload-b64", bytes.NewReader(body))

	srv.handleUploadBase64(httptest.NewRecorder(), req)

	if fake.video != 1 {
		t.Fatalf("video calls = %d, want 1: a video with no numbers is still the video call", fake.video)
	}
	if fake.width != 0 || fake.height != 0 {
		t.Fatalf("numbers = %dx%d, want them absent so the uploader reads the file", fake.width, fake.height)
	}
}
