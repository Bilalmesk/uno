package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"uno/internal/store"
	"uno/internal/tg"
)

type stagedUploadFixture struct {
	active atomic.Bool
	silent atomic.Bool
	run    func(context.Context, *os.File, string, string, string) (store.Message, error)
}

func (f *stagedUploadFixture) Current() bool { return f.active.Load() }

func (f *stagedUploadFixture) Send(ctx context.Context, source *os.File, name, mime, caption string, silent bool) (store.Message, error) {
	f.silent.Store(silent)
	return f.run(ctx, source, name, mime, caption)
}

func encodeUploadAction(t *testing.T, dst func(http.ResponseWriter, *http.Request), data any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	dst(w, httptest.NewRequest(http.MethodPost, "/api/large-upload", bytes.NewReader(body)))
	return w
}

func stageFixture(t *testing.T, dir string, stages *uploadStages, grant *stagedUploadFixture, size int64) string {
	t.Helper()
	grant.active.Store(true)
	reply := encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
		startLargeUpload(w, r, dir, stages, func(_ context.Context, peer string, n int64) (largeUploadAuthorization, error) {
			if peer != "user:7" || n != size {
				t.Fatalf("unexpected approval target %q / %d", peer, n)
			}
			return grant, nil
		})
	}, beginLargeUpload{Peer: "user:7", Name: "synthetic.mp4", Mime: "video/mp4", Caption: "draft", Size: size, Silent: true})
	var out struct {
		ID    string `json:"id"`
		Chunk int    `json:"chunk_bytes"`
	}
	if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &out) != nil || len(out.ID) != 32 || out.Chunk != uploadChunk {
		t.Fatalf("begin: %d %s", reply.Code, reply.Body)
	}
	return out.ID
}

func stageChunk(t *testing.T, stages *uploadStages, id string, offset int64, chunk []byte) *httptest.ResponseRecorder {
	t.Helper()
	return encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) { appendLargeUpload(w, r, stages) },
		map[string]any{"id": id, "offset": offset, "data_b64": base64.StdEncoding.EncodeToString(chunk)})
}

func finishStage(t *testing.T, stages *uploadStages, id string) *httptest.ResponseRecorder {
	t.Helper()
	return encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
		sendLargeUpload(w, r, stages, func(string, string, int64, error) {})
	}, map[string]string{"id": id})
}

func noStageFiles(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(dir, "tmp"))
	if err != nil || len(entries) != 0 {
		t.Fatalf("files left in stage: %v, %v", entries, err)
	}
}

func TestLargeUploadStagedBytesSendOnceAndCleanUp(t *testing.T) {
	const size = tg.SingleRequestUploadLimit + 1
	dir := t.TempDir()
	stages := &uploadStages{}
	t.Cleanup(stages.cancel)
	fixture := &stagedUploadFixture{}
	sent, data := 0, bytes.Repeat([]byte{19}, uploadChunk)
	expected := sha256.New()
	fixture.run = func(ctx context.Context, f *os.File, name, mime, caption string) (store.Message, error) {
		sent++
		if !fixture.silent.Load() {
			t.Fatal("staged upload lost its silent delivery setting")
		}
		stat, err := f.Stat()
		if err != nil || stat.Size() != size || name != "synthetic.mp4" || mime != "video/mp4" || caption != "draft" {
			t.Fatalf("wrong staged file or metadata: %v %q %q %q %v", stat, name, mime, caption, err)
		}
		actual := sha256.New()
		if written, err := io.Copy(actual, f); err != nil || written != size ||
			!bytes.Equal(actual.Sum(nil), expected.Sum(nil)) {
			t.Fatalf("staged bytes changed: %d bytes, SHA-256 %x (wanted %x), %v", written, actual.Sum(nil), expected.Sum(nil), err)
		}
		return store.Message{PeerKey: "user:7", MsgID: 9}, ctx.Err()
	}
	id := stageFixture(t, dir, stages, fixture, size)
	if got := finishStage(t, stages, id); got.Code != http.StatusBadRequest || sent != 0 {
		t.Fatalf("incomplete stage: %d %s (sent %d)", got.Code, got.Body, sent)
	}
	if got := stageChunk(t, stages, id, 1, []byte{19}); got.Code != http.StatusBadRequest {
		t.Fatal("out-of-order chunk was accepted")
	}
	for offset := int64(0); offset < size; {
		chunk := data[:min(int64(len(data)), size-offset)]
		chunk[0] = byte(offset / uploadChunk)
		_, _ = expected.Write(chunk)
		got := stageChunk(t, stages, id, offset, chunk)
		if got.Code != http.StatusOK {
			t.Fatalf("chunk %d: %d %s", offset, got.Code, got.Body)
		}
		offset += int64(len(chunk))
	}
	if sent != 0 {
		t.Fatal("byte preparation sent a chat message")
	}
	if got := finishStage(t, stages, id); got.Code != http.StatusOK || sent != 1 {
		t.Fatalf("finish: %d %s (sent %d)", got.Code, got.Body, sent)
	}
	if got := finishStage(t, stages, id); got.Code != http.StatusConflict || sent != 1 || bytes.Contains(got.Body.Bytes(), []byte("not_sent")) {
		t.Fatalf("repeat could send or falsely report non-delivery: %d %s", got.Code, got.Body)
	}
	noStageFiles(t, dir)
}

func TestLargeUpload64BitOffsetAndCancelledAccount(t *testing.T) {
	dir := t.TempDir()
	stages, other := &uploadStages{}, &uploadStages{}
	fixture := &stagedUploadFixture{}
	t.Cleanup(stages.cancel)
	id := stageFixture(t, dir, stages, fixture, tg.MaxLargeUploadSize)
	// Seek at the same 64-bit offset without writing there (this keeps the
	// test small even on Windows), then model the already staged bytes.
	stages.mu.Lock()
	offset := tg.MaxLargeUploadSize - 1
	file := stages.stage.file
	seek, err := file.Seek(offset, io.SeekStart)
	if err == nil && seek == offset {
		_, err = file.Seek(0, io.SeekStart)
	}
	stages.stage.written = offset
	stages.mu.Unlock()
	if err != nil || seek != offset {
		t.Fatalf("64-bit sparse seek: %d %v", seek, err)
	}
	if got := stageChunk(t, other, id, offset, []byte{42}); got.Code != http.StatusConflict {
		t.Fatal("another profile accepted the old capability")
	}
	if got := stageChunk(t, stages, id, offset, []byte{42}); got.Code != http.StatusOK {
		t.Fatalf("high byte offset failed: %d %s", got.Code, got.Body)
	}
	fixture.active.Store(false)
	if got := finishStage(t, stages, id); got.Code != http.StatusConflict {
		t.Fatalf("inactive account reached final submission: %d %s", got.Code, got.Body)
	}
	noStageFiles(t, dir)
}

func TestLargeUploadFailedLimitsNeverAllocateDisk(t *testing.T) {
	for _, reason := range []error{tg.ErrLargeUploadUnverified, &tg.UploadSizeLimit{Bytes: 2097152000}} {
		t.Run(fmt.Sprint(reason), func(t *testing.T) {
			dir := t.TempDir()
			stages := &uploadStages{}
			got := encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
				startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) { return nil, reason })
			}, beginLargeUpload{Peer: "user:7", Name: "synthetic", Size: tg.MaxLargeUploadSize})
			if got.Code < 400 || !bytes.Contains(got.Body.Bytes(), []byte("not_sent")) {
				t.Fatalf("unexpected response: %d %s", got.Code, got.Body)
			}
			if _, err := os.Stat(filepath.Join(dir, "tmp")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("unverified upload prepared disk: %s", err)
			}
		})
	}
}

func TestLargeUploadCancelledDuringSendRemovesFileAfterItCloses(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	fixture := &stagedUploadFixture{}
	id := stageFixture(t, dir, stages, fixture, tg.MaxLargeUploadSize)
	stages.mu.Lock()
	stages.stage.written = stages.stage.size // already covered with actual bytes above
	stages.mu.Unlock()
	entered, stopped := make(chan *os.File, 1), make(chan struct{})
	fixture.run = func(ctx context.Context, f *os.File, _, _, _ string) (store.Message, error) {
		entered <- f
		<-ctx.Done()
		<-stopped // hold the open handle like a worker unwinding on Windows
		return store.Message{}, tg.ErrUploadNotSubmitted
	}
	reply := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/large-upload/send",
		bytes.NewBufferString(`{"id":"`+id+`"}`))
	done := make(chan struct{})
	go func() {
		defer close(done)
		sendLargeUpload(reply, request, stages, func(string, string, int64, error) {})
	}()
	finished := false
	defer func() {
		if !finished {
			stages.cancel()
			close(stopped)
			<-done
		}
	}()
	var handle *os.File
	select {
	case handle = <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("send did not begin")
	}
	waitingReply, approvals, waitingDone := beginWaitingLargeStage(t, dir, stages)
	waitLargeStageParked(t, stages, waitingDone)
	stages.cancel()
	// Retirement invalidates waiters promptly, but the sender still owns its
	// open file until its cancellation has unwound.
	waitLargeStageReply(t, waitingDone)
	assertRetiredLargeStage(t, waitingReply, approvals)
	if _, err := handle.Stat(); err != nil {
		t.Fatalf("closed active file before its sender finished: %v", err)
	}
	close(stopped)
	<-done
	finished = true
	// Stat can return a raw invalid-handle error on Windows. Seek goes
	// through the file descriptor's closed check on all platforms.
	if _, err := handle.Seek(0, io.SeekCurrent); !errors.Is(err, os.ErrClosed) {
		t.Fatalf("active upload handle was not closed after draining: %v", err)
	}
	noStageFiles(t, dir)
}

func TestLargeUploadDowngradeReplyAndCleanup(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	const priorPremiumLimit = tg.MaxLargeUploadSize
	fixture := &stagedUploadFixture{
		run: func(context.Context, *os.File, string, string, string) (store.Message, error) {
			return store.Message{}, &tg.UploadSizeLimit{Bytes: 2097152000}
		},
	}
	id := stageFixture(t, dir, stages, fixture, priorPremiumLimit)
	stages.mu.Lock()
	stages.stage.written = priorPremiumLimit
	stages.mu.Unlock()
	got := finishStage(t, stages, id)
	if got.Code != http.StatusRequestEntityTooLarge || !bytes.Contains(got.Body.Bytes(), []byte("2097152000")) {
		t.Fatalf("new Telegram limit was hidden: %d %s", got.Code, got.Body)
	}
	noStageFiles(t, dir)
}

func TestRaw64MiBCrossoverDoesNotStartStaging(t *testing.T) {
	stages := &uploadStages{}
	dir := t.TempDir()
	got := encodeUploadAction(t, func(w http.ResponseWriter, r *http.Request) {
		startLargeUpload(w, r, dir, stages, func(context.Context, string, int64) (largeUploadAuthorization, error) {
			t.Fatal("64 MiB belongs to the established attachment path")
			return nil, nil
		})
	}, beginLargeUpload{Peer: "user:7", Name: "synthetic", Size: tg.SingleRequestUploadLimit})
	if got.Code != http.StatusBadRequest {
		t.Fatalf("unexpected status: %d", got.Code)
	}
}

func TestLargeUploadStagesExpireWithoutReusingOldCapabilities(t *testing.T) {
	dir := t.TempDir()
	stages := &uploadStages{}
	fixture := &stagedUploadFixture{}
	firstID := stageFixture(t, dir, stages, fixture, tg.SingleRequestUploadLimit+1)
	stages.mu.Lock()
	first := stages.stage
	stages.mu.Unlock()
	stages.expire(first)
	noStageFiles(t, dir)
	secondID := stageFixture(t, dir, stages, fixture, tg.SingleRequestUploadLimit+1)
	stages.expire(first) // a delayed timer cannot delete a new stage
	if got := stageChunk(t, stages, firstID, 0, make([]byte, uploadChunk)); got.Code != http.StatusConflict {
		t.Fatal("expired stage capability became usable again")
	}
	if got := stageChunk(t, stages, secondID, 0, make([]byte, uploadChunk)); got.Code != http.StatusOK {
		t.Fatalf("old expiry deleted the new stage: %d %s", got.Code, got.Body)
	}
	stages.cancel()
	noStageFiles(t, dir)
}
