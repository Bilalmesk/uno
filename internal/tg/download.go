package tg

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/download"
	"uno/internal/store"
)

var errVaultPartial = errors.New("Uno cannot use this partial. Move any .part file aside, remove this queue entry, then queue a fresh download.")
var errVaultDestination = errors.New("Uno left the existing files untouched. Move the conflicting file aside, remove this queue entry, then queue a fresh download.")

type downloadBuilder func(tg.InputFileLocationClass) *downloader.Builder

type vaultDownloadResult struct {
	Bytes            int64
	File             os.FileInfo
	AlreadyPublished bool
}

type vaultWriteAt func([]byte, int64) (int, error)

func (write vaultWriteAt) WriteAt(data []byte, offset int64) (int, error) { return write(data, offset) }

// contiguousWriter observes actual WriteAt offsets, not gotd's aggregate
// progress or the file extent. Parallel workers can complete out of order.
type contiguousWriter struct {
	ctx          context.Context
	file         io.WriterAt
	size, prefix int64
	written      map[int64]int64
}

func (w *contiguousWriter) WriteAt(data []byte, off int64) (int, error) {
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	if off < w.prefix || off >= w.size || off%download.PartSize != 0 ||
		int64(len(data)) != min(int64(download.PartSize), w.size-off) {
		return 0, io.ErrUnexpectedEOF
	}
	n, err := w.file.WriteAt(data, off)
	if err != nil {
		return n, err
	}
	w.written[off] = int64(n)
	for {
		span, ok := w.written[w.prefix]
		if !ok {
			break
		}
		delete(w.written, w.prefix)
		w.prefix += span
	}
	return n, nil
}

// transfer writes the missing suffix without changing the established worker
// policy. UI progress retains gotd's aggregate count; only w.prefix is saved.
func transfer(ctx context.Context, newBuilder downloadBuilder, loc tg.InputFileLocationClass, file io.WriterAt, size, start int64, threads int, progress func(done int64)) (int64, error) {
	if size <= 0 || start < 0 || start >= size || start%download.PartSize != 0 {
		return start, fmt.Errorf("invalid download range")
	}
	w := &contiguousWriter{ctx: ctx, file: file, size: size, prefix: start, written: make(map[int64]int64)}
	builder := newBuilder(loc).WithOffset(start).WithSize(size).WithThreads(max(1, threads))
	if progress != nil {
		builder = builder.WithProgress(func(done, _ int64) {
			progress(min(size, done)) // gotd already added the resume offset.
		})
	}
	_, err := builder.Parallel(ctx, w)
	if err == nil && w.prefix != size {
		err = io.ErrUnexpectedEOF
	}
	return w.prefix, err
}

func hashVaultPrefix(file *os.File, prefix int64) ([]byte, error) {
	hash := sha256.New()
	n, err := io.Copy(hash, io.NewSectionReader(file, 0, prefix))
	if err != nil {
		return nil, err
	}
	if n != prefix {
		return nil, io.ErrUnexpectedEOF
	}
	return hash.Sum(nil), nil
}

// openVaultPartial never truncates someone else's file. A pre-checkpoint
// partial (including legacy sparse files) is not safe to interpret.
func openVaultPartial(path string, size, prefix int64, proven bool) (*os.File, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) && !proven {
		return os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	}
	if err != nil || !proven || !info.Mode().IsRegular() || info.Size() < prefix || info.Size() > size {
		return nil, errVaultPartial
	}
	file, err := os.OpenFile(path, os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	got, err := file.Stat()
	if err != nil || !os.SameFile(info, got) || got.Size() < prefix || got.Size() > size {
		_ = file.Close()
		return nil, errVaultPartial
	}
	return file, nil
}

type vaultSource func(context.Context, store.Download) (MediaInfo, error)

// DownloadAttachment fetches or resumes the exact live document named by the
// account's Vault index. A scan does not put its posts in the chat cache.
func (m *Manager) DownloadAttachment(ctx context.Context, dl store.Download, progress func(done, total int64)) (vaultDownloadResult, error) {
	m.mu.Lock()
	client, self, ready, run := m.client, m.self, m.state == StateReady, m.runContext
	m.mu.Unlock()
	if client == nil || self == nil || self.ID <= 0 || !ready {
		return vaultDownloadResult{}, errVaultSourceOffline
	}
	// The queue can survive signing out of this profile. Stop its current
	// network transfer with the Telegram run, without stopping the queue.
	if run != nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithCancel(ctx)
		stop := context.AfterFunc(run, cancel)
		defer stop()
		defer cancel()
	}
	current := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		m.mu.Lock()
		same := m.client == client && m.self == self && m.state == StateReady
		m.mu.Unlock()
		if !same {
			return errVaultSourceOffline
		}
		if !m.st.DownloadRunCurrent(dl) {
			return store.ErrDownloadRunStale
		}
		return nil
	}
	return m.downloadAttachment(ctx, dl, progress, client.Download, func(ctx context.Context, dl store.Download) (MediaInfo, error) {
		peer, err := m.inputPeer(dl.PeerKey)
		if err != nil || folderPeerKey(peer, self.ID) != dl.PeerKey {
			return MediaInfo{}, errVaultSourceUnavailable
		}
		// Only the metadata check is bounded here; the file can be large.
		verifyCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		info, err := m.indexedVaultSource(verifyCtx, dl, client.API(), peer, self.ID)
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			return MediaInfo{}, errVaultSourceVerify
		}
		return info, err
	}, current)
}

func (m *Manager) downloadAttachment(ctx context.Context, dl store.Download, progress func(int64, int64), newBuilder downloadBuilder, source vaultSource, current func() error) (saved vaultDownloadResult, retErr error) {
	if dl.PeerKey == "" || dl.MsgID <= 0 || !strings.HasSuffix(dl.Path, ".part") {
		return vaultDownloadResult{}, fmt.Errorf("that download does not name a partial file and message")
	}
	scope := m.vaultScope()
	if current == nil {
		current = func() error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if !m.st.DownloadRunCurrent(dl) {
				return store.ErrDownloadRunStale
			}
			return nil
		}
	}
	if err := current(); err != nil {
		return vaultDownloadResult{}, err
	}
	info, err := source(ctx, dl)
	if err != nil {
		return vaultDownloadResult{}, err
	}
	if err := current(); err != nil {
		return vaultDownloadResult{}, err
	}
	if info.PhotoID != 0 || info.DocID <= 0 || info.Size <= 0 {
		return vaultDownloadResult{}, errVaultPartial
	}
	if (dl.FileID != 0 && dl.FileID != info.DocID) || (dl.Size != 0 && dl.Size != info.Size) {
		return vaultDownloadResult{}, fmt.Errorf("The Telegram file changed. %w", errVaultPartial)
	}
	loc, err := fileLocation(info, false)
	if err != nil {
		return vaultDownloadResult{}, err
	}

	cp, found, err := m.st.DownloadCheckpoint(dl)
	if errors.Is(err, store.ErrDownloadCheckpoint) {
		return vaultDownloadResult{}, errVaultPartial
	}
	if err != nil {
		return vaultDownloadResult{}, err
	}
	if found && (cp.DocumentID != info.DocID || cp.Size != info.Size) {
		return vaultDownloadResult{}, fmt.Errorf("The Telegram file changed. %w", errVaultPartial)
	}
	if (found && cp.PartSize != download.PartSize) || (!found && dl.Offset != 0) {
		return vaultDownloadResult{}, errVaultPartial
	}
	if !found {
		cp = store.DownloadCheckpoint{DocumentID: info.DocID, Size: info.Size, PartSize: download.PartSize}
	}

	// Do not write when a different final already exists. Recover a crash
	// between publication and SQLite commit only if the final matches our
	// complete verified checkpoint (MoveFile on Windows leaves no .part).
	final := strings.TrimSuffix(dl.Path, ".part")
	if finalInfo, err := os.Lstat(final); err == nil {
		if !found || cp.Prefix != cp.Size || !finalInfo.Mode().IsRegular() || finalInfo.Size() != cp.Size {
			return vaultDownloadResult{}, errVaultDestination
		}
		partInfo, partErr := os.Lstat(dl.Path)
		if errors.Is(partErr, os.ErrNotExist) {
			fd, openErr := os.Open(final)
			if openErr != nil {
				return vaultDownloadResult{}, errVaultDestination
			}
			defer fd.Close()
			actual, statErr := fd.Stat()
			if statErr != nil || !os.SameFile(finalInfo, actual) || actual.Size() != cp.Size {
				return vaultDownloadResult{}, errVaultDestination
			}
			digest, hashErr := hashVaultPrefix(fd, cp.Size)
			if hashErr != nil || !bytes.Equal(digest, cp.Digest) {
				return vaultDownloadResult{}, errVaultDestination
			}
			if err := current(); err != nil {
				return vaultDownloadResult{}, err
			}
			return vaultDownloadResult{Bytes: cp.Size, File: actual, AlreadyPublished: true}, nil
		}
		if partErr != nil || !partInfo.Mode().IsRegular() || !os.SameFile(partInfo, finalInfo) {
			return vaultDownloadResult{}, errVaultDestination
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return vaultDownloadResult{}, errVaultDestination
	}

	if err := current(); err != nil {
		return vaultDownloadResult{}, err
	}
	var file *os.File
	err = m.vaultScanCommit(scope, func() error {
		var openErr error
		file, openErr = openVaultPartial(dl.Path, cp.Size, cp.Prefix, found)
		return openErr
	})
	if err != nil {
		return vaultDownloadResult{}, err
	}
	start := cp.Prefix
	defer func() {
		if err := file.Close(); err != nil {
			saved, retErr = vaultDownloadResult{Bytes: start}, errors.Join(retErr, err)
		}
	}()
	checkpoint := func(prefix int64) error {
		if err := file.Sync(); err != nil {
			return err
		}
		digest, err := hashVaultPrefix(file, prefix)
		if err != nil {
			return err
		}
		cp.Prefix, cp.Digest = prefix, digest
		return m.vaultScanCommit(scope, func() error { return m.st.SaveDownloadCheckpoint(dl, cp) })
	}
	if found {
		digest, err := hashVaultPrefix(file, start)
		if err != nil || !bytes.Equal(digest, cp.Digest) {
			return vaultDownloadResult{}, errVaultPartial
		}
	} else if err := checkpoint(0); err != nil {
		return vaultDownloadResult{}, err
	}
	completed := func() (vaultDownloadResult, error) {
		if err := current(); err != nil {
			return vaultDownloadResult{Bytes: cp.Prefix}, err
		}
		info, err := file.Stat()
		if err != nil || info.Size() != cp.Size {
			return vaultDownloadResult{}, errVaultPartial
		}
		return vaultDownloadResult{Bytes: cp.Size, File: info}, nil
	}
	if start == cp.Size {
		return completed()
	}

	if err := current(); err != nil {
		return vaultDownloadResult{Bytes: start}, err
	}
	threads := download.Parallel(cp.Size-start, download.MaxParallel)
	// A source may deliver a chunk after cancellation. Serialize only the
	// local write with account cleanup, never the remote fetch or hashing.
	writer := vaultWriteAt(func(data []byte, offset int64) (int, error) {
		var n int
		err := m.vaultScanCommit(scope, func() error {
			if err := current(); err != nil {
				return err
			}
			var writeErr error
			n, writeErr = file.WriteAt(data, offset)
			return writeErr
		})
		return n, err
	})
	prefix, err := transfer(ctx, newBuilder, loc, writer, cp.Size, start, threads, func(written int64) {
		if progress != nil {
			progress(written, cp.Size)
		}
	})
	if prefix > start {
		if cpErr := checkpoint(prefix); cpErr != nil {
			return vaultDownloadResult{Bytes: start}, errors.Join(err, cpErr)
		}
	}
	if err != nil {
		return vaultDownloadResult{Bytes: prefix}, err
	}
	return completed()
}
