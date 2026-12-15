package tg

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"math/rand"
	"os"
	"path/filepath"
	"sync"
	"testing"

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
	filename := filepath.Join(dir, "sample.png")
	if err := os.WriteFile(filename, raw.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name, peer string
		wantSelf   bool
		cacheSelf  bool
		wantError  bool
	}{
		{name: "uncached own chat", peer: "user:30", wantSelf: true},
		{name: "own cached chat without access hash", peer: "user:30", wantSelf: true, cacheSelf: true},
		{name: "cached other user", peer: "user:31"},
		{name: "unknown other user", peer: "user:32", wantError: true},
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
						if _, ok := req.Media.(*tg.InputMediaUploadedPhoto); !ok || req.Message != "synthetic caption" {
							return fmt.Errorf("unexpected media or caption: %T, %q", req.Media, req.Message)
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
			msg, err := m.SendFile(t.Context(), tt.peer, filename, "sample.png", "image/png", "synthetic caption")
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
