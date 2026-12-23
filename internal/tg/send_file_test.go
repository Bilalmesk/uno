package tg

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math/rand"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

func TestSendFileResolvesSavedMessages(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if err := st.UpsertPeer(store.Peer{Key: "user:31", ID: 31, Kind: store.KindUser, AccessHash: 17}); err != nil {
		t.Fatal(err)
	}

	// An actual, deterministic, roughly 225 kB screenshot-shaped PNG.
	img := image.NewRGBA(image.Rect(0, 0, 320, 230))
	rng := rand.New(rand.NewSource(123))
	_, _ = rng.Read(img.Pix)
	for i := 3; i < len(img.Pix); i += 4 {
		img.Pix[i] = 255
	}
	var raw bytes.Buffer
	if err := png.Encode(&raw, img); err != nil {
		t.Fatal(err)
	}
	// Both attachment routes pass a temporary file with no user-facing name
	// or extension to SendFile, rather than a path from the file picker.
	stage, err := os.CreateTemp(dir, "upload-*")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := stage.Write(raw.Bytes()); err != nil {
		stage.Close()
		t.Fatal(err)
	}
	if err := stage.Close(); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name, peer   string
		selectedName string
		wantName     string
		wantSelf     bool
		cacheSelf    bool
		wantError    bool
	}{
		{name: "uncached own chat", peer: "user:30", selectedName: "sample.png", wantName: "sample.png", wantSelf: true},
		{name: "own cached chat without access hash", peer: "user:30", selectedName: "folder/sample.png", wantName: "sample.png", wantSelf: true, cacheSelf: true},
		{name: "cached other user", peer: "user:31", selectedName: `C:\folder\sample.png`, wantName: "sample.png"},
		{name: "control characters fall back", peer: "user:31", selectedName: "bad\nname.png", wantName: "file"},
		{name: "unknown other user", peer: "user:32", selectedName: "sample.png", wantError: true},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			if tt.cacheSelf {
				if err := st.UpsertPeer(store.Peer{Key: tt.peer, ID: 30, Kind: store.KindUser, Self: true, Title: "Own display name"}); err != nil {
					t.Fatal(err)
				}
			}
			var mu sync.Mutex
			parts := make(map[int][]byte)
			sent := 0
			// This client is never started. The middleware answers all requests
			// directly; nothing opens a connection or uses a real account.
			mock := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
				return func(_ context.Context, in bin.Encoder, out bin.Decoder) error {
					mu.Lock()
					defer mu.Unlock()
					switch req := in.(type) {
					case *tg.UploadSaveFilePartRequest:
						parts[req.FilePart] = bytes.Clone(req.Bytes)
						out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
						return nil
					case *tg.MessagesSendMediaRequest:
						sent++
						if tt.wantSelf {
							if _, ok := req.Peer.(*tg.InputPeerSelf); !ok {
								return fmt.Errorf("sent to %T; want InputPeerSelf", req.Peer)
							}
						} else if user, ok := req.Peer.(*tg.InputPeerUser); !ok || user.UserID != 31 || user.AccessHash != 17 {
							return fmt.Errorf("sent to %#v; want cached user 31 and its access hash", req.Peer)
						}
						photo, ok := req.Media.(*tg.InputMediaUploadedPhoto)
						if !ok || req.Message != "synthetic caption" {
							return fmt.Errorf("unexpected media or caption: %T, %q", req.Media, req.Message)
						}
						file, ok := photo.File.(*tg.InputFile)
						if !ok {
							return fmt.Errorf("expected photo input file; got %T", photo.File)
						}
						if file.Name != tt.wantName {
							return fmt.Errorf("Telegram received photo name %q; want only the original basename %q", file.Name, tt.wantName)
						}
						out.(*tg.UpdatesBox).Updates = &tg.Updates{}
						return nil
					default:
						return fmt.Errorf("unexpected mock RPC %T", in)
					}
				}
			})
			client := telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{mock}})
			m := &Manager{st: st, self: &Self{ID: 30}, client: client}
			msg, err := m.SendFile(t.Context(), tt.peer, stage.Name(), tt.selectedName, "image/png", "synthetic caption", false)
			if tt.wantError {
				if err == nil || sent != 0 || len(parts) != 0 {
					t.Fatalf("unknown peer must fail before any RPC; err=%v sent=%d parts=%d", err, sent, len(parts))
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if sent != 1 || msg.PeerKey != tt.peer || msg.MediaKind != "photo" {
				t.Fatalf("unexpected send (%d calls): %#v", sent, msg)
			}
			var uploaded bytes.Buffer
			for i := 0; i < len(parts); i++ {
				_, _ = uploaded.Write(parts[i])
			}
			if !bytes.Equal(raw.Bytes(), uploaded.Bytes()) {
				t.Fatalf("uploaded %d bytes; want exact %d bytes", uploaded.Len(), raw.Len())
			}
		})
	}
}

func TestSendAudioAddsAudioAttributeAndStandInDuration(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	path := filepath.Join(dir, "upload-audio-stage")
	if err := os.WriteFile(path, bytes.Repeat([]byte("mp3"), 1024), 0o600); err != nil {
		t.Fatal(err)
	}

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
	m := &Manager{st: st, self: &Self{ID: 30}, client: client}
	msg, err := m.SendAudio(t.Context(), "user:30", path, "C:Nightcall.mp3", "audio/mpeg", "caption", 200, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got == nil || len(got.Attributes) != 2 {
		t.Fatalf("audio document attributes = %+v", got)
	}
	name, ok := got.Attributes[0].(*tg.DocumentAttributeFilename)
	if !ok || name.FileName != "Nightcall.mp3" {
		t.Fatalf("first attribute = %#v, want filename", got.Attributes[0])
	}
	file, ok := got.File.(*tg.InputFile)
	if !ok || file.Name != "Nightcall.mp3" {
		t.Fatalf("audio input file = %#v, want original basename Nightcall.mp3", got.File)
	}
	track, ok := got.Attributes[1].(*tg.DocumentAttributeAudio)
	if !ok || track.Voice || track.Duration != 200 || track.Title != "Nightcall" {
		t.Fatalf("audio attribute = %#v", got.Attributes[1])
	}
	if msg.MediaKind != "audio" {
		t.Fatalf("stand-in kind = %q, want audio", msg.MediaKind)
	}
	var info MediaInfo
	if err := json.Unmarshal([]byte(msg.MediaJSON), &info); err != nil {
		t.Fatal(err)
	}
	if info.Name != "Nightcall.mp3" || info.Mime != "audio/mpeg" || info.Duration != 200 {
		t.Fatalf("stand-in media info = %+v", info)
	}
}

func TestSendDocumentDistinguishesUnsubmittedUploadFromUnknownFinalSend(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "cache.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	// Synthetic document bytes only, not a real app. More than one part lets
	// the error occur after a successful staging call but before chat send.
	raw := bytes.Repeat([]byte("fixture"), 64<<10)
	path := filepath.Join(dir, "upload-staging-file")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	const name, mime = "fixture.apk", "application/vnd.android.package-archive"
	const selectedName = `C:\private\fixture.apk`

	for _, phase := range []string{"upload_part", "final_rpc", "accepted"} {
		t.Run(phase, func(t *testing.T) {
			uploadErr := errors.New("synthetic file part refusal")
			replyErr := errors.New("synthetic lost reply after final send")
			var mu sync.Mutex
			parts := make(map[int][]byte)
			var sent int
			var updates []UploadProgress
			firstAck := make(chan struct{})
			ctx := WithUploadReporter(t.Context(), func(p UploadProgress) {
				updates = append(updates, p)
				if phase == "upload_part" && p.Acked > 0 && len(updates) == 2 {
					close(firstAck)
				}
			})
			middleware := telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {
				return func(ctx context.Context, in bin.Encoder, out bin.Decoder) error {
					// Parts run in parallel. Don't let a later refusal cancel the
					// first worker before this fixture has observed its acknowledgement.
					if req, ok := in.(*tg.UploadSaveFilePartRequest); ok && phase == "upload_part" && req.FilePart > 0 {
						select {
						case <-firstAck:
							return uploadErr
						case <-ctx.Done():
							return ctx.Err()
						case <-time.After(5 * time.Second):
							return errors.New("missing first part acknowledgement")
						}
					}
					mu.Lock()
					defer mu.Unlock()
					switch req := in.(type) {
					case *tg.UploadSaveFilePartRequest:
						parts[req.FilePart] = bytes.Clone(req.Bytes)
						out.(*tg.BoolBox).Bool = &tg.BoolTrue{}
						return nil
					case *tg.MessagesSendMediaRequest:
						sent++
						if len(updates) == 0 || updates[len(updates)-1].Stage != "confirming" {
							return errors.New("chat send started without a confirming phase")
						}
						doc, ok := req.Media.(*tg.InputMediaUploadedDocument)
						if !ok || doc.MimeType != mime || len(doc.Attributes) != 1 {
							return fmt.Errorf("unexpected document type: %T", req.Media)
						}
						filename, ok := doc.Attributes[0].(*tg.DocumentAttributeFilename)
						file, small := doc.File.(*tg.InputFile)
						if !ok || filename.FileName != name || req.Message != "caption" || !small || file.Name != name {
							return errors.New("original document name or caption was not kept")
						}
						if phase == "final_rpc" {
							return replyErr
						}
						out.(*tg.UpdatesBox).Updates = &tg.Updates{}
						return nil
					default:
						return fmt.Errorf("unexpected synthetic RPC %T", in)
					}
				}
			})
			// The middleware answers every RPC without a connection.
			client := telegram.NewClient(1, "unused", telegram.Options{Middlewares: []telegram.Middleware{middleware}})
			m := &Manager{st: st, self: &Self{ID: 30}, client: client}
			msg, err := m.SendFile(ctx, "user:30", path, selectedName, mime, "caption", false)
			total := int64(len(raw))
			if len(updates) < 2 || updates[0] != (UploadProgress{Stage: "uploading", Total: total}) {
				t.Fatalf("expected upload start, got %+v", updates)
			}
			last := updates[len(updates)-1]
			if phase == "upload_part" {
				if last.Stage != "uploading" || last.Acked != int64(len(parts[0])) {
					t.Fatalf("credited failed part: %+v", updates)
				}
			} else if last != (UploadProgress{Stage: "confirming", Acked: total, Total: total}) {
				t.Fatalf("missing final confirmation stage: %+v", updates)
			}

			switch phase {
			case "upload_part":
				if !errors.Is(err, uploadErr) || !errors.Is(err, ErrUploadNotSubmitted) || sent != 0 || len(parts) != 1 {
					t.Fatalf("staging failed after one part; chat send must not start: err=%v parts=%d sends=%d", err, len(parts), sent)
				}
			case "final_rpc":
				if !errors.Is(err, replyErr) || errors.Is(err, ErrUploadNotSubmitted) || sent != 1 {
					t.Fatalf("uncertain final send must not be retried or reported as unsubmitted: err=%v sends=%d", err, sent)
				}
			case "accepted":
				var got bytes.Buffer
				for i := 0; i < len(parts); i++ {
					got.Write(parts[i])
				}
				if err != nil || sent != 1 || msg.MediaKind != "document" || !bytes.Equal(got.Bytes(), raw) {
					t.Fatalf("synthetic document not accepted with exact bytes: err=%v sends=%d got=%d", err, sent, got.Len())
				}
			}
		})
	}
}

func TestAttachmentBasename(t *testing.T) {
	for input, want := range map[string]string{
		"لقطة الشاشة.PNG":                  "لقطة الشاشة.PNG",
		"/private/screenshots/photo.png":   "photo.png",
		`C:\private\screenshots\photo.png`: "photo.png",
		"C:relative.webp":                  "relative.webp",
		"..":                               "file",
		"/":                                "file",
		"":                                 "file",
		"bad\x00name.png":                  "file",
	} {
		if got := attachmentBasename(input); got != want {
			t.Errorf("attachmentBasename(%q) = %q, want %q", input, got, want)
		}
	}
}
