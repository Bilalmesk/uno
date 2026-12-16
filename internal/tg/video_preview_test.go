package tg

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

func TestVideoPreviewRecoveryEligibility(t *testing.T) {
	msg := store.Message{MediaKind: "video"}
	info := MediaInfo{Kind: "video", DocID: 456, ThumbType: "m"}
	if !recoverableVideoPreview(msg, info) {
		t.Fatal("ordinary advertised video should be eligible")
	}
	for _, other := range []store.Message{
		{MediaKind: "round"}, {MediaKind: "photo"}, {MediaKind: "video", Deleted: true}, {MediaKind: "video", TTL: 5},
	} {
		if recoverableVideoPreview(other, info) {
			t.Fatalf("unexpected preview recovery for %+v", other)
		}
	}
	info.ThumbType = ""
	if recoverableVideoPreview(msg, info) {
		t.Fatal("no advertised still cannot trigger a movie download")
	}
}

func TestVideoPreviewRefreshAndPublish(t *testing.T) {
	expired := tgerr.New(400, "FILE_REFERENCE_EXPIRED")
	invalid := tgerr.New(400, "FILE_REFERENCE_INVALID")
	transport := errors.New("synthetic transport error")
	localIO := &os.PathError{Op: "write", Path: "synthetic private cache path", Err: os.ErrPermission}
	for _, tc := range []struct {
		name                 string
		initial, final, want error
		calls, refreshes     int
	}{
		{"cached reference works", nil, nil, nil, 1, 0},
		{"expired reference", expired, nil, nil, 2, 1},
		{"invalid reference", invalid, nil, nil, 2, 1},
		{"transport error never retries", transport, nil, transport, 1, 0},
		{"local I/O error stays private", localIO, nil, errVideoPreviewCache, 1, 0},
		{"second expiration does not loop", expired, expired, expired, 2, 1},
		{"missing advertisement", expired, nil, ErrNoMediaThumbnail, 0, 0},
		{"renewal kept the old reference", expired, nil, errVideoPreviewUnavailable, 1, 1},
		{"renewal changed the document", expired, nil, errVideoPreviewUnavailable, 1, 1},
		{"renewal changed the advertised still", expired, nil, errVideoPreviewUnavailable, 1, 1},
		{"renewal is protected", expired, nil, ErrVideoSaveProtected, 1, 1},
		{"account changed during proof", expired, nil, errVideoPreviewUnavailable, 1, 1},
		{"canceled during retry", expired, nil, context.Canceled, 2, 1},
		{"empty preview must not publish", nil, nil, errVideoPreviewUnavailable, 1, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "preview")
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			current := true
			prior := MediaInfo{Kind: "video", DocID: 456, FileRef: "AQ==", ThumbType: "m"}
			if tc.name == "missing advertisement" {
				prior.ThumbType = ""
			}
			fresh := prior
			fresh.FileRef = "Ag=="
			calls, refreshes := 0, 0
			err := writeVideoPreview(ctx, prior, path, func() bool { return current }, func() (MediaInfo, error) {
				refreshes++
				switch tc.name {
				case "renewal kept the old reference":
					fresh.FileRef = prior.FileRef
				case "renewal changed the document":
					fresh.DocID++
				case "renewal changed the advertised still":
					fresh.ThumbType = "x"
				case "renewal is protected":
					return MediaInfo{}, ErrVideoSaveProtected
				case "account changed during proof":
					current = false
				}
				return fresh, nil
			}, func(loc tg.InputFileLocationClass, out string) error {
				calls++
				l, ok := loc.(*tg.InputDocumentFileLocation)
				if !ok || l.ID != prior.DocID || l.ThumbSize != "m" {
					t.Fatalf("a download was not the exact advertised video still: %T %+v", loc, loc)
				}
				if string(l.FileReference) != string([]byte{uint8(calls)}) {
					t.Fatalf("thumbnail request %d used the wrong reference", calls)
				}
				if out == path {
					t.Fatal("a private staging file is required")
				}
				if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("preview visible before completion: %v", err)
				}
				if tc.name == "empty preview must not publish" {
					return nil
				}
				wantErr := tc.initial
				if calls == 2 {
					wantErr = tc.final
				}
				data := "complete"
				if wantErr != nil {
					data = "incomplete earlier preview"
				}
				if err := os.WriteFile(out, []byte(data), 0o600); err != nil {
					return err
				}
				if tc.name == "canceled during retry" && calls == 2 {
					cancel()
				}
				return wantErr
			})
			if !errors.Is(err, tc.want) || calls != tc.calls || refreshes != tc.refreshes {
				t.Fatalf("got %v, %d downloads, %d metadata refreshes", err, calls, refreshes)
			}
			data, readErr := os.ReadFile(path)
			if tc.want == nil && (readErr != nil || string(data) != "complete") {
				t.Fatalf("expected complete preview, got %q: %v", data, readErr)
			}
			if tc.want != nil && !errors.Is(readErr, os.ErrNotExist) {
				t.Fatal("failed or retired preview reached the cache")
			}
			files, err := filepath.Glob(filepath.Join(filepath.Dir(path), ".video-preview-*"))
			if err != nil || len(files) != 0 {
				t.Fatalf("staging files not cleaned up: %v (%v)", files, err)
			}
		})
	}
}

func TestVideoPreviewOnlyRenewsTheExactUnprotectedTelegramDocument(t *testing.T) {
	for _, scenario := range []string{"allowed", "protected private chat", "expired media", "replaced document"} {
		t.Run(scenario, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "preview")
			doc := &tg.Document{ID: 456, Size: 3000, FileReference: []byte{2}, MimeType: "video/mp4",
				Thumbs:     []tg.PhotoSizeClass{&tg.PhotoSize{Type: "m", W: 180, H: 120, Size: 300}},
				Attributes: []tg.DocumentAttributeClass{&tg.DocumentAttributeVideo{Duration: 12}}}
			media := &tg.MessageMediaDocument{Document: doc}
			msg := &tg.Message{ID: 12, PeerID: &tg.PeerUser{UserID: 5}, Media: media}
			f := &directVideoSaveFixture{t: t, msg: msg, full: &tg.UsersUserFull{FullUser: tg.UserFull{ID: 5}}}
			switch scenario {
			case "protected private chat":
				f.full.FullUser.NoforwardsPeerEnabled = true
			case "expired media":
				media.TTLSeconds = 1
			case "replaced document":
				doc.ID++
			}
			calls := 0
			prior := MediaInfo{Kind: "video", DocID: 456, FileRef: "AQ==", ThumbType: "m"}
			err := writeVideoPreview(t.Context(), prior, path, func() bool { return true }, func() (MediaInfo, error) {
				return exactSavableVideo(t.Context(), f, &tg.InputPeerUser{UserID: 5, AccessHash: 888}, "user:5", 12, prior.DocID, 90)
			}, func(loc tg.InputFileLocationClass, out string) error {
				calls++
				if calls == 1 {
					return tgerr.New(400, "FILE_REFERENCE_EXPIRED")
				}
				if loc := loc.(*tg.InputDocumentFileLocation); loc.ID != 456 || loc.ThumbSize != "m" || len(loc.FileReference) != 1 || loc.FileReference[0] != 2 {
					t.Fatalf("retry was not the same still with renewed reference: %+v", loc)
				}
				return os.WriteFile(out, []byte("complete"), 0o600)
			})
			if scenario == "allowed" {
				if err != nil || calls != 2 || f.messages != 1 || f.lookups != 1 {
					t.Fatalf("renewal not verified: %v, %d downloads, %d messages, %d accounts", err, calls, f.messages, f.lookups)
				}
			} else if err == nil || calls != 1 || f.messages != 1 {
				t.Fatalf("refused renewal downloaded: %v, %d downloads, %d messages", err, calls, f.messages)
			}
		})
	}
}
