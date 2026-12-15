package tg

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"
)

// memoryFile answers upload.getFile from a slice, with the same rules the real
// server applies: the offset is what it is asked for, the limit is capped at
// 1 MB, and a read past the end returns nothing rather than an error.
type memoryFile struct {
	data []byte
	read int
}

func (f *memoryFile) UploadGetFile(ctx context.Context, req *tg.UploadGetFileRequest) (tg.UploadFileClass, error) {
	if req.Offset >= int64(len(f.data)) {
		return &tg.UploadFile{Type: &tg.StorageFileUnknown{}, Bytes: nil}, nil
	}
	end := req.Offset + int64(req.Limit)
	if end > int64(len(f.data)) {
		end = int64(len(f.data))
	}
	f.read++
	return &tg.UploadFile{Type: &tg.StorageFileUnknown{}, Bytes: f.data[req.Offset:end]}, nil
}

func (f *memoryFile) UploadGetFileHashes(ctx context.Context, req *tg.UploadGetFileHashesRequest) ([]tg.FileHash, error) {
	return nil, nil
}

func (f *memoryFile) UploadReuploadCDNFile(ctx context.Context, req *tg.UploadReuploadCDNFileRequest) ([]tg.FileHash, error) {
	return nil, nil
}

func (f *memoryFile) UploadGetCDNFileHashes(ctx context.Context, req *tg.UploadGetCDNFileHashesRequest) ([]tg.FileHash, error) {
	return nil, nil
}

func (f *memoryFile) UploadGetWebFile(ctx context.Context, req *tg.UploadGetWebFileRequest) (*tg.UploadWebFile, error) {
	return &tg.UploadWebFile{}, nil
}

// The engine's transfer has to write a whole file, then continue from a part
// boundary without losing what is already there. This drives the real
// downloader against a client that answers from memory, so it exercises the
// offsets and the resume rather than a stub of my own logic.
func TestTransferWritesTheFileAndResumesFromAPartBoundary(t *testing.T) {
	data := make([]byte, 3*512*1024+1234)
	for i := range data {
		data[i] = byte(i % 251)
	}
	size := int64(len(data))
	client := &memoryFile{data: data}
	loc := &tg.InputDocumentFileLocation{ID: 1, AccessHash: 1, FileReference: []byte{1, 2, 3}}
	target := filepath.Join(t.TempDir(), "clip.part")
	newBuilder := func(l tg.InputFileLocationClass) *downloader.Builder {
		return downloader.NewDownloader().Download(client, l)
	}

	if _, err := transfer(context.Background(), newBuilder, loc, target, size, 0, 2, nil); err != nil {
		t.Fatalf("first download: %v", err)
	}
	got, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	if !bytes.Equal(got, data) {
		t.Fatalf("the file on disk differs from what the client served (%d bytes vs %d)", len(got), len(data))
	}

	// A restart finds the first part on disk and the rest missing.
	if err := os.Truncate(target, 512*1024); err != nil {
		t.Fatalf("truncate: %v", err)
	}
	before := client.read
	if _, err := transfer(context.Background(), newBuilder, loc, target, size, 512*1024, 2, nil); err != nil {
		t.Fatalf("resume: %v", err)
	}
	if client.read == before {
		t.Fatal("the resume fetched nothing")
	}
	got, err = os.ReadFile(target)
	if err != nil {
		t.Fatalf("read back after resume: %v", err)
	}
	if !bytes.Equal(got, data) {
		t.Fatalf("after a resume the file differs from the source (%d bytes vs %d)", len(got), len(data))
	}
}
