package ipc

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"testing"
	"time"
)

func TestNativeUploadCanStartWhilePreviewsFillThePipe(t *testing.T) {
	var fixture bytes.Buffer
	pixels := image.NewRGBA(image.Rect(0, 0, 208, 208))
	for i := 3; i < len(pixels.Pix); i += 4 {
		pixels.Pix[i] = 255
	}
	enc := png.Encoder{CompressionLevel: png.NoCompression}
	if err := enc.Encode(&fixture, pixels); err != nil {
		t.Fatal(err)
	}
	if fixture.Len() < 125_000 || fixture.Len() > 140_000 {
		t.Fatalf("expected a PNG around 131 kB, got %d bytes", fixture.Len())
	}
	const scope = "synthetic-account"
	const previews = 8
	readStarted := make(chan struct{}, previews)
	releaseReads := make(chan struct{})
	releaseSend := make(chan struct{}, 1)
	defer close(releaseReads)
	defer close(releaseSend)
	uploads := make(chan bool, 2)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/media-b64", func(w http.ResponseWriter, _ *http.Request) {
		readStarted <- struct{}{}
		<-releaseReads
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("POST /api/upload-b64", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Data string `json:"data_b64"`
			Peer string `json:"peer"`
		}
		err := json.NewDecoder(r.Body).Decode(&req)
		raw, decodeErr := base64.StdEncoding.DecodeString(req.Data)
		uploads <- err == nil && decodeErr == nil && bytes.Equal(raw, fixture.Bytes()) &&
			req.Peer == "user:1" && r.Header.Get("X-Uno-Account-Scope") == scope
		<-releaseSend
		_, _ = w.Write([]byte(`{"message":{"msg_id":1}}`))
	})
	in, out := start(t, mux)
	encoder := json.NewEncoder(in)
	for i := range previews {
		err := encoder.Encode(Request{ID: int64(i + 1), Path: "/api/media-b64", Method: "GET", Scope: scope})
		if err != nil {
			t.Fatal(err)
		}
	}
	for range previews {
		select {
		case <-readStarted:
		case <-time.After(time.Second):
			t.Fatal("previews did not fill the normal request pool")
		}
	}
	body, err := json.Marshal(map[string]string{
		"peer": "user:1", "mime": "image/png", "filename": "fixture.png",
		"data_b64": base64.StdEncoding.EncodeToString(fixture.Bytes()),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := encoder.Encode(Request{ID: 101, Path: "/api/upload-b64", Method: "POST", Scope: scope, Body: body}); err != nil {
		t.Fatal(err)
	}
	select {
	case forwarded := <-uploads:
		if !forwarded {
			t.Fatal("upload lost its PNG bytes, recipient, or scope")
		}
	case <-time.After(time.Second):
		reply := out.wait(t, 1)[0]
		t.Fatalf("upload did not reach handler while previews ran: status=%d error=%q", reply.Status, reply.Error)
	}

	if err := encoder.Encode(Request{ID: 102, Path: "/api/upload-b64", Method: "POST", Scope: scope, Body: body}); err != nil {
		t.Fatal(err)
	}
	reply := out.wait(t, 1)[0]
	var result struct {
		Code    string `json:"code"`
		NotSent bool   `json:"not_sent"`
	}
	if reply.ID != 102 || reply.Scope != scope || reply.Status != http.StatusServiceUnavailable ||
		json.Unmarshal(reply.Body, &result) != nil || result.Code != "upload_busy" || !result.NotSent {
		t.Fatalf("refusal must confirm this request never started: %+v %s", reply, reply.Body)
	}
	select {
	case <-uploads:
		t.Fatal("a second upload got through the single reserved slot")
	default:
	}
	if err := encoder.Encode(Request{ID: 103, Path: "/api/media-b64", Method: "GET", Scope: scope}); err != nil {
		t.Fatal(err)
	}
	refused := out.wait(t, 2)[1]
	if refused.ID != 103 || refused.Status != http.StatusServiceUnavailable || refused.Scope != scope {
		t.Fatalf("ordinary request bound changed: %+v", refused)
	}
	releaseSend <- struct{}{}
	confirmed := out.wait(t, 3)[2]
	if confirmed.ID != 101 || confirmed.Status != http.StatusOK || confirmed.Scope != scope ||
		string(confirmed.Body) != `{"message":{"msg_id":1}}` {
		t.Fatalf("upload confirmation: %+v %s", confirmed, confirmed.Body)
	}
}
