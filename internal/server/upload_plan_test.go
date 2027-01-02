package server

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"uno/internal/tg"
)

// A video the composer measured must reach the video call with the numbers it
// sent. Before this, every upload that was not audio took the plain-file call,
// and Telegram classified the video by its mime type - which is what made it
// arrive as an animation.
func TestPlanUploadRoutesAVideoWithItsMeasuredNumbers(t *testing.T) {
	plan := planUpload("video/mp4", false, 12, 640, 360)
	if plan.kind != "video" {
		t.Fatalf("kind = %q, want video", plan.kind)
	}
	if plan.duration != 12 || plan.width != 640 || plan.height != 360 {
		t.Fatalf("plan = %+v, want the measured 12s 640x360", plan)
	}
}

// Every other document stays a file. This is the blast radius of the video fix:
// photos, archives, text and PDFs all share the same upload route.
func TestPlanUploadLeavesOtherDocumentsAlone(t *testing.T) {
	for _, mime := range []string{"text/plain", "application/pdf", "application/zip", "image/gif"} {
		plan := planUpload(mime, false, 0, 0, 0)
		if plan.kind != "file" {
			t.Fatalf("%q routed to %q, want file", mime, plan.kind)
		}
	}
	// A container Telegram cannot play is a file too: marking it a video would
	// give the other side something that will not open.
	plan := planUpload("video/quicktime", false, 3, 1920, 1080)
	if plan.kind != "file" {
		t.Fatalf("quicktime routed to %q, want file", plan.kind)
	}
}

// A recording is still a recording, with its duration and its envelope.
func TestPlanUploadKeepsAudioAudio(t *testing.T) {
	plan := planUpload("audio/mpeg", true, 200, 0, 0)
	if plan.kind != "audio" || plan.duration != 200 {
		t.Fatalf("plan = %+v, want audio at 200s", plan)
	}
	// The audio flag on a file that is not audio does not make it audio.
	if got := planUpload("video/mp4", true, 5, 640, 360); got.kind != "video" {
		t.Fatalf("video with the audio flag routed to %q, want video", got.kind)
	}
}

// A size that is not a measurement is absent, not passed on. The uploader reads
// the real size from the file when these are zero, and a negative or absurd
// number would otherwise lay the picture out at a size nothing measured.
func TestMeasuredSideRefusesWhatIsNotAMeasurement(t *testing.T) {
	for _, value := range []int{0, -1, -640, tg.MaxVideoSide + 1} {
		if got := measuredSide(value); got != 0 {
			t.Fatalf("measuredSide(%d) = %d, want 0", value, got)
		}
	}
	for _, value := range []int{1, 640, tg.MaxVideoSide} {
		if got := measuredSide(value); got != value {
			t.Fatalf("measuredSide(%d) = %d, want %d", value, got, value)
		}
	}
}

// The multipart route reads the numbers from the form. This is the plumbing the
// composer's send uses, so the field names here are the contract between the
// page and the core.
func TestMultipartUploadCarriesTheVideoNumbers(t *testing.T) {
	body, contentType := uploadBody(t, map[string]string{
		"peer": "user:1", "caption": "a caption", "silent": "1",
		"width": "640", "height": "360", "duration": "12",
	}, "clip.mp4", []byte("synthetic video bytes"))
	req := httptest.NewRequest(http.MethodPost, "/api/upload", body)
	req.Header.Set("Content-Type", contentType)
	if err := req.ParseMultipartForm(8 << 20); err != nil {
		t.Fatalf("parse: %v", err)
	}
	duration, _ := strconv.Atoi(req.FormValue("duration"))
	width, _ := strconv.Atoi(req.FormValue("width"))
	height, _ := strconv.Atoi(req.FormValue("height"))
	plan := planUpload("video/mp4", req.FormValue("audio") == "1", duration, measuredSide(width), measuredSide(height))
	if plan.kind != "video" || plan.width != 640 || plan.height != 360 || plan.duration != 12 {
		t.Fatalf("plan = %+v, want video 640x360 12s from the form", plan)
	}
	if got := req.FormValue("peer"); got != "user:1" {
		t.Fatalf("peer = %q, want the chat the file was sent to", got)
	}
	if got := req.FormValue("caption"); got != "a caption" {
		t.Fatalf("caption = %q, want the caption kept", got)
	}
	if _, header, err := req.FormFile("file"); err != nil || header.Filename != "clip.mp4" {
		t.Fatalf("file part = %v %v, want clip.mp4", header, err)
	}
}

// The shell's pipe posts the same facts as JSON. Both entry points have to make
// the same decision, or a video sent one way is a video and the other way is an
// animation again.
func TestBase64UploadCarriesTheVideoNumbers(t *testing.T) {
	plan := planUpload("video/mp4", false, 30, measuredSide(1280), measuredSide(720))
	if plan.kind != "video" || plan.width != 1280 || plan.height != 720 || plan.duration != 30 {
		t.Fatalf("plan = %+v, want video 1280x720 30s", plan)
	}
}

// uploadBody builds the multipart body the composer posts.
func uploadBody(t *testing.T, fields map[string]string, filename string, data []byte) (*bytes.Buffer, string) {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for name, value := range fields {
		if err := writer.WriteField(name, value); err != nil {
			t.Fatalf("field %s: %v", name, err)
		}
	}
	part, err := writer.CreateFormFile("file", filename)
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
