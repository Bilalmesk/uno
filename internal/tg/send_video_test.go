package tg

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// captureUpload runs one upload against a synthetic Telegram and returns the
// document it was asked to send. Nothing here reaches the network: the
// middleware answers the upload parts and the send itself.
func captureUpload(t *testing.T, send func(*Manager) (store.Message, error)) (*tg.InputMediaUploadedDocument, store.Message) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	var got *tg.InputMediaUploadedDocument
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			switch req := in.(type) {
			case *tg.UploadSaveFilePartRequest:
				out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
				return nil
			case *tg.MessagesSendMediaRequest:
				doc, ok := req.Media.(*tg.InputMediaUploadedDocument)
				if !ok {
					return fmt.Errorf("unexpected media %T", req.Media)
				}
				got = doc
				out.(*tg.UpdatesBox).Updates = &tg.Updates{}
				return nil
			default:
				return fmt.Errorf("unexpected RPC %T", in)
			}
		}
	})
	client := telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})
	// A ready manager with a live run context: an upload is admitted under the
	// account it starts with, and a manager with no run to retire is not a state
	// production can be in.
	m := &Manager{st: st, self: &Self{ID: 30}, client: client, state: StateReady, runContext: context.Background()}
	msg, err := send(m)
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if got == nil {
		t.Fatal("no document was sent")
	}
	return got, msg
}

// writeStage puts bytes in a staged upload file, the way the HTTP layer does
// before it calls into the manager.
func writeStage(t *testing.T, name string, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// videoAttributes returns the video attribute and fails when the set is not the
// one Telegram needs to treat the file as a playable video.
func videoAttributes(t *testing.T, doc *tg.InputMediaUploadedDocument) *tg.DocumentAttributeVideo {
	t.Helper()
	var video *tg.DocumentAttributeVideo
	for _, attr := range doc.Attributes {
		switch typed := attr.(type) {
		case *tg.DocumentAttributeAnimated:
			t.Fatalf("the upload carries DocumentAttributeAnimated; a video must never be sent as an animation")
		case *tg.DocumentAttributeVideo:
			if video != nil {
				t.Fatalf("more than one video attribute")
			}
			video = typed
		}
	}
	if video == nil {
		t.Fatalf("no DocumentAttributeVideo among %d attributes; Telegram will store this as an animation", len(doc.Attributes))
	}
	return video
}

// A video the composer measured is sent with the size and duration Telegram
// needs to lay it out. This is the whole fix for a video arriving as a GIF:
// Telegram classifies by attribute, so the video attribute has to be there.
func TestSendVideoCarriesMeasuredSizeAndDuration(t *testing.T) {
	path := writeStage(t, "clip.mp4", bytes.Repeat([]byte("video"), 512))
	doc, msg := captureUpload(t, func(m *Manager) (store.Message, error) {
		return m.SendVideo(t.Context(), "user:30", path, "clip.mp4", "video/mp4", "caption", 12, 640, 360, false)
	})
	if len(doc.Attributes) != 2 {
		t.Fatalf("attributes = %d, want filename and video", len(doc.Attributes))
	}
	name, ok := doc.Attributes[0].(*tg.DocumentAttributeFilename)
	if !ok || name.FileName != "clip.mp4" {
		t.Fatalf("first attribute = %#v, want the filename", doc.Attributes[0])
	}
	video := videoAttributes(t, doc)
	if video.W != 640 || video.H != 360 || video.Duration != 12 {
		t.Fatalf("video attribute = %dx%d %vs, want 640x360 12s", video.W, video.H, video.Duration)
	}
	if !video.SupportsStreaming {
		t.Fatal("video attribute does not support streaming; the player cannot start before the file is complete")
	}
	if video.RoundMessage {
		t.Fatal("a normal video must not be marked as a round message")
	}
	if doc.MimeType != "video/mp4" {
		t.Fatalf("mime = %q, want video/mp4", doc.MimeType)
	}
	if msg.MediaKind != "video" {
		t.Fatalf("media kind = %q, want video", msg.MediaKind)
	}
}

// When the composer had no numbers, the size is read from the file itself
// rather than sent as a zero. The fixture is a real 32x16 two-second file.
func TestSendVideoReadsSizeFromTheFile(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "media", "testdata", "tiny32x16.mp4"))
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	path := writeStage(t, "measured.mp4", raw)
	doc, _ := captureUpload(t, func(m *Manager) (store.Message, error) {
		return m.SendVideo(t.Context(), "user:30", path, "measured.mp4", "video/mp4", "", 0, 0, 0, false)
	})
	video := videoAttributes(t, doc)
	if video.W != 32 || video.H != 16 {
		t.Fatalf("video size = %dx%d, want the file's 32x16", video.W, video.H)
	}
	if video.Duration != 2 {
		t.Fatalf("video duration = %v, want the file's 2s", video.Duration)
	}
}

// A file with a video mime but no readable size is sent as a plain document.
// A video attribute with a zero size would be a squashed picture, and the
// animation attribute is never an option, so this is the only honest fallback.
func TestSendVideoWithoutReadableSizeStaysADocument(t *testing.T) {
	path := writeStage(t, "unknown.mp4", []byte("no container here"))
	doc, msg := captureUpload(t, func(m *Manager) (store.Message, error) {
		return m.SendVideo(t.Context(), "user:30", path, "unknown.mp4", "video/mp4", "", 0, 0, 0, false)
	})
	if len(doc.Attributes) != 1 {
		t.Fatalf("attributes = %d, want the filename alone", len(doc.Attributes))
	}
	for _, attr := range doc.Attributes {
		switch attr.(type) {
		case *tg.DocumentAttributeAnimated:
			t.Fatal("an unmeasurable video must never be sent as an animation")
		case *tg.DocumentAttributeVideo:
			t.Fatal("a video attribute without a size would draw a squashed picture")
		}
	}
	if !doc.ForceFile {
		t.Fatal("a video with no readable size must be sent with ForceFile, or Telegram classifies it by mime and it is an animation again")
	}
	if msg.MediaKind != "document" {
		t.Fatalf("media kind = %q, want document", msg.MediaKind)
	}
}

// Every other document shares this attribute list, so the change has to leave
// them exactly as they were: one filename attribute and nothing else.
func TestSendFileStillSendsOneFilenameAttribute(t *testing.T) {
	path := writeStage(t, "note.txt", []byte("plain text"))
	doc, msg := captureUpload(t, func(m *Manager) (store.Message, error) {
		return m.SendFile(t.Context(), "user:30", path, "note.txt", "text/plain", "", false)
	})
	if len(doc.Attributes) != 1 {
		t.Fatalf("attributes = %d, want the filename alone", len(doc.Attributes))
	}
	if _, ok := doc.Attributes[0].(*tg.DocumentAttributeFilename); !ok {
		t.Fatalf("attribute = %#v, want the filename", doc.Attributes[0])
	}
	if msg.MediaKind != "document" {
		t.Fatalf("media kind = %q, want document", msg.MediaKind)
	}
}

// The size is only read for containers Telegram can play. A quicktime file is
// not one, and marking it as a video would give the other side a file that
// cannot open.
func TestVideoMimeIsNarrow(t *testing.T) {
	for _, mime := range []string{"video/mp4", "video/webm", "video/ogg", "VIDEO/MP4"} {
		if !VideoMime(mime) {
			t.Fatalf("%q must be treated as a video", mime)
		}
	}
	for _, mime := range []string{"video/quicktime", "video/x-matroska", "image/gif", "application/octet-stream", ""} {
		if VideoMime(mime) {
			t.Fatalf("%q must not be treated as a video", mime)
		}
	}
}

// An upload belongs to the account it was admitted under. A manager whose run
// has been retired must refuse before anything is staged, so a switched account
// cannot leave a stale video behind on the old one.
func TestSendVideoRefusesARetiredAccount(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	path := writeStage(t, "clip.mp4", bytes.Repeat([]byte("v"), 64))

	sent := 0
	mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
		return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
			sent++
			return fmt.Errorf("nothing may be sent: %T", in)
		}
	})
	client := telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})
	retired, cancel := context.WithCancel(context.Background())
	cancel()
	m := &Manager{st: st, self: &Self{ID: 30}, client: client, state: StateReady, runContext: retired}

	if _, err := m.SendVideo(context.Background(), "user:30", path, "clip.mp4", "video/mp4", "", 5, 640, 360, false); !errors.Is(err, ErrUploadOffline) {
		t.Fatalf("err = %v, want ErrUploadOffline", err)
	}
	if sent != 0 {
		t.Fatalf("%d RPCs were made for a retired account, want none", sent)
	}
}
