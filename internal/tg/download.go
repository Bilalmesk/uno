package tg

import (
	"context"
	"encoding/json"
	"fmt"
	"os"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/download"
	"uno/internal/store"
)

// transfer downloads the rest of a file into target, writing at absolute
// offsets so a resume keeps the bytes that are already there.
//
// start must be a multiple of the downloader's part size (512 KB, the same
// number the queue plans with), which is why the resume point is always a part
// boundary. It is taken as a parameter rather than reached for so a test can
// drive it with a client that answers from memory.
func transfer(ctx context.Context, newBuilder func(tg.InputFileLocationClass) *downloader.Builder, loc tg.InputFileLocationClass, target string, size, start int64, threads int, progress func(done int64)) (int64, error) {
	if size <= 0 {
		return start, fmt.Errorf("that file does not say how big it is")
	}
	if threads <= 0 {
		threads = 1
	}
	f, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return start, err
	}
	defer f.Close()

	builder := newBuilder(loc).
		WithOffset(start).
		WithSize(size).
		WithThreads(threads)
	// gotd counts progress from the start of the file, already including the
	// offset given to WithOffset. Adding start again reported a resumed file as
	// past 100% and made the bar jump on every resume.
	last := start
	if progress != nil {
		builder = builder.WithProgress(func(done, total int64) {
			if done > size {
				done = size
			}
			if done > last {
				last = done
				progress(done)
			}
		})
	}
	if _, err := builder.Parallel(ctx, f); err != nil {
		// Keep the furthest byte confirmed written instead of dropping back to
		// start: a resumed or interrupted file still shows how far it got.
		return last, err
	}
	st, err := f.Stat()
	if err != nil {
		return last, err
	}
	return st.Size(), nil
}

// DownloadAttachment fetches one queued attachment into the file the queue
// named, resuming from the parts already on disk.
//
// The resume point is the first part that is missing, so the download carries
// on with every stream it had rather than dropping to one: that is the whole
// reason the queue stores a bitmap and not a byte count.
func (m *Manager) DownloadAttachment(ctx context.Context, dl store.Download, progress func(done, total int64)) (int64, error) {
	if dl.PeerKey == "" || dl.MsgID == 0 {
		return 0, fmt.Errorf("that download does not name a message")
	}
	msg, err := m.st.GetMessage(dl.PeerKey, dl.MsgID)
	if err != nil {
		return 0, fmt.Errorf("message not cached")
	}
	if msg.MediaJSON == "" {
		return 0, fmt.Errorf("message has no media")
	}
	var info MediaInfo
	if err := json.Unmarshal([]byte(msg.MediaJSON), &info); err != nil {
		return 0, err
	}
	size := dl.Size
	if size <= 0 {
		size = info.Size
	}
	if size <= 0 {
		return 0, fmt.Errorf("that file does not say how big it is")
	}
	loc, err := fileLocation(info, false)
	if err != nil {
		return 0, err
	}

	partSize, total, done, err := m.st.DownloadParts(dl.ID)
	if err != nil || total == 0 {
		partSize, total, err = download.Grid(size)
		if err != nil {
			return 0, err
		}
		if err := m.st.SetDownloadParts(dl.ID, partSize, total); err != nil {
			return 0, err
		}
		done = make([]bool, total)
	}

	start := int64(0)
	for i, d := range done {
		if !d {
			start = int64(i) * partSize
			break
		}
	}
	if start >= size {
		// Everything is on disk already; nothing to fetch.
		return size, nil
	}

	target := dl.Path
	if target == "" {
		return 0, fmt.Errorf("that download has no file to write to")
	}

	client := m.connectedClient()
	if client == nil {
		return start, fmt.Errorf("not connected to Telegram")
	}
	threads := download.Parallel(size-start, download.MaxParallel)
	n, err := transfer(ctx, client.Download, loc, target, size, start, threads, func(written int64) {
		if progress != nil {
			progress(written, size)
		}
	})
	if n > 0 {
		_ = m.st.SetDownloadProgress(dl.ID, n)
		for i := 0; i < total; i++ {
			if int64(i+1)*partSize <= n {
				_ = m.st.MarkDownloadPart(dl.ID, i)
			}
		}
	}
	return n, err
}
