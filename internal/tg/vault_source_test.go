package tg

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/download"
	"uno/internal/store"
)

const indexedFixtureDocument int64 = 9007199254740993

func TestVaultDownloadsIndexedPostWithoutChatCache(t *testing.T) {
	dir := t.TempDir()
	st := openIntegrityStore(t, dir)
	m := &Manager{st: st}

	for _, kind := range []string{"exact", "resume", "wrong-peer", "wrong-message", "changed-file", "changed-size", "protected-message", "protected-channel", "ttl", "deleted", "paused", "switched"} {
		t.Run(kind, func(t *testing.T) {
			payload := bytes.Repeat([]byte("vault data"), 2048)
			if kind == "resume" {
				payload = bytes.Repeat([]byte("vault data"), download.PartSize/5)
			}
			const peerKey = "channel:5"
			if err := st.PutVaultItem(store.VaultItem{
				PeerKey: peerKey, MsgID: 12, Quality: kind, FileID: indexedFixtureDocument, Size: int64(len(payload)),
			}); err != nil {
				t.Fatal(err)
			}
			part := filepath.Join(dir, kind+".part")
			_, err := st.EnqueueDownload(store.Download{MediaID: "channel:5|12", Variant: kind, FileID: indexedFixtureDocument,
				PeerKey: peerKey, MsgID: 12, Size: int64(len(payload)), Path: part})
			if err != nil {
				t.Fatal(err)
			}
			dl, found, err := st.ClaimNextDownload(1)
			if err != nil || !found || dl.Variant != kind {
				t.Fatalf("claimed %#v, %v, %v", dl, found, err)
			}

			if kind == "resume" {
				prefix := payload[:download.PartSize]
				digest := sha256.Sum256(prefix)
				if err := os.WriteFile(part, prefix, 0o600); err != nil {
					t.Fatal(err)
				}
				if err := st.SaveDownloadCheckpoint(dl, store.DownloadCheckpoint{
					DocumentID: indexedFixtureDocument, Size: int64(len(payload)), PartSize: download.PartSize,
					Prefix: download.PartSize, Digest: digest[:],
				}); err != nil {
					t.Fatal(err)
				}
			}

			channel := &tg.Channel{ID: 5, AccessHash: 888}
			doc := &tg.Document{ID: indexedFixtureDocument, AccessHash: 42, Size: int64(len(payload)), FileReference: []byte{1, 3}, MimeType: "application/octet-stream"}
			media := &tg.MessageMediaDocument{Document: doc}
			msg := &tg.Message{ID: 12, PeerID: &tg.PeerChannel{ChannelID: 5}, Media: media}
			fake := &videoSaveFixture{t: t, data: &tg.MessagesChannelMessages{Messages: []tg.MessageClass{msg}, Chats: []tg.ChatClass{channel}}}
			var want error
			switch kind {
			case "wrong-peer":
				msg.PeerID = &tg.PeerChannel{ChannelID: 6}
				want = errVaultSourceUnavailable
			case "wrong-message":
				msg.ID++
				want = errVaultSourceUnavailable
			case "changed-file":
				doc.ID++
				want = errVaultSourceUnavailable
			case "changed-size":
				doc.Size++
				want = errVaultSourceUnavailable
			case "protected-message":
				msg.Noforwards = true
				want = errVaultSourceProtected
			case "protected-channel":
				channel.Noforwards = true
				want = errVaultSourceProtected
			case "ttl":
				media.TTLSeconds = 10
				want = errVaultSourceProtected
			case "deleted":
				fake.data.Messages = []tg.MessageClass{&tg.MessageEmpty{ID: 12}}
				want = errVaultSourceUnavailable
			case "paused":
				want = store.ErrDownloadRunStale
			case "switched":
				want = errVaultSourceOffline
			}
			sameAccount := true
			file := &integrityMemorySource{memoryFile: memoryFile{data: payload}}
			check := func() error {
				if !sameAccount {
					return errVaultSourceOffline
				}
				if !st.DownloadRunCurrent(dl) {
					return store.ErrDownloadRunStale
				}
				return nil
			}
			lookup := func(ctx context.Context, dl store.Download) (MediaInfo, error) {
				info, err := m.indexedVaultSource(ctx, dl, fake, &tg.InputPeerChannel{ChannelID: 5, AccessHash: 888}, 9)
				if kind == "paused" {
					if pauseErr := st.PauseDownload(dl.ID); pauseErr != nil {
						t.Fatal(pauseErr)
					}
				}
				if kind == "switched" {
					sameAccount = false
				}
				return info, err
			}
			result, err := m.downloadAttachment(t.Context(), dl, nil, func(loc tg.InputFileLocationClass) *downloader.Builder {
				input, ok := loc.(*tg.InputDocumentFileLocation)
				if !ok || input.ID != indexedFixtureDocument || !bytes.Equal(input.FileReference, []byte{1, 3}) {
					t.Fatalf("download did not carry exact document and refreshed reference: %#v", loc)
				}
				return file.builder(loc)
			}, lookup, check)
			if !errors.Is(err, want) || fake.channel != 1 {
				t.Fatalf("lookup count=%d error=%v, want %v", fake.channel, err, want)
			}
			if want != nil {
				if _, err := os.Stat(part); !errors.Is(err, os.ErrNotExist) || file.reads() != 0 {
					t.Fatalf("failed validation touched a partial or requested bytes: %v / %d", err, file.reads())
				}
			} else {
				blob, err := os.ReadFile(part)
				if err != nil || result.Bytes != int64(len(payload)) || !bytes.Equal(blob, payload) {
					t.Fatalf("downloaded %d bytes, expected %d: %v", result.Bytes, len(payload), err)
				}
				if kind == "resume" {
					for _, offset := range file.offsets {
						if offset < download.PartSize {
							t.Fatalf("download reread a verified prefix at offset %d", offset)
						}
					}
				}
				if _, err := st.GetMessage(peerKey, 12); !errors.Is(err, sql.ErrNoRows) {
					t.Fatalf("Vault populated the history cache: %v", err)
				}
			}
		})
	}
}

func TestVaultMissingIndexAndDatabaseErrorAreDistinct(t *testing.T) {
	st := openIntegrityStore(t, t.TempDir())
	m := &Manager{st: st}
	fake := &videoSaveFixture{t: t}
	peer := &tg.InputPeerChannel{ChannelID: 5}
	job := store.Download{PeerKey: "channel:5", MsgID: 12, Variant: "missing"}
	if _, err := m.indexedVaultSource(t.Context(), job, fake, peer, 9); !errors.Is(err, errVaultSourceUnavailable) {
		t.Fatalf("no indexed item: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := m.indexedVaultSource(t.Context(), job, fake, peer, 9); !errors.Is(err, errVaultSourceIndex) {
		t.Fatalf("closed database: %v", err)
	}
	if fake.channel != 0 {
		t.Fatal("invalid index triggered a remote lookup")
	}
}
