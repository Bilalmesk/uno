package tg

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/bin"
	"github.com/gotd/td/telegram/uploader"
	"github.com/gotd/td/tg"
)

type smallOriginalUpload struct {
	original []byte
}

func (s *smallOriginalUpload) UploadSaveFilePart(_ context.Context, part *tg.UploadSaveFilePartRequest) (bool, error) {
	if part.FilePart != 0 || s.original != nil {
		return false, fmt.Errorf("unexpected part %d", part.FilePart)
	}
	s.original = append([]byte(nil), part.Bytes...)
	return true, nil
}

func (s *smallOriginalUpload) UploadSaveBigFilePart(_ context.Context, _ *tg.UploadSaveBigFilePartRequest) (bool, error) {
	return false, fmt.Errorf("a tiny original shouldn't use the large-file API")
}

func TestUploadOriginalPhotoAsTelegramDocument(t *testing.T) {
	var pngBytes bytes.Buffer
	if err := png.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 4, 3))); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "upload-opaque-temp-name")
	if err := os.WriteFile(path, pngBytes.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	const filename = "Illustration — original.png"
	const mime = "image/png"
	fake := &smallOriginalUpload{}
	file, err := uploadNamedFile(context.Background(), uploader.NewUploader(fake), path, filename)
	input, ok := file.(*tg.InputFile)
	if err != nil || !ok || input.Name != filename || !bytes.Equal(fake.original, pngBytes.Bytes()) {
		t.Fatalf("original upload: file %+v, error %v, bytes preserved %v", file, err, bytes.Equal(fake.original, pngBytes.Bytes()))
	}

	media, kind := uploadedFileMedia(file, filename, mime, false)
	if _, ok := media.(*tg.InputMediaUploadedPhoto); !ok || kind != "photo" {
		t.Fatalf("default photo mode changed: %+v %q", media, kind)
	}
	media, kind = uploadedFileMedia(file, filename, mime, true)
	doc, ok := media.(*tg.InputMediaUploadedDocument)
	if !ok || kind != "file" {
		t.Fatalf("original file mode: %+v %q", media, kind)
	}
	var wire bin.Buffer
	if err := doc.Encode(&wire); err != nil {
		t.Fatal(err)
	}
	var decoded tg.InputMediaUploadedDocument
	if err := decoded.Decode(&wire); err != nil {
		t.Fatal(err)
	}
	if !decoded.ForceFile || decoded.MimeType != mime || len(decoded.Attributes) != 1 {
		t.Fatalf("Telegram wire document lacks force-file or metadata: %+v", decoded)
	}
	attr, ok := decoded.Attributes[0].(*tg.DocumentAttributeFilename)
	if !ok || attr.FileName != filename {
		t.Fatalf("Telegram wire document filename: %+v", decoded.Attributes[0])
	}

	gif, kind := uploadedFileMedia(file, "loop.gif", "image/gif", false)
	if ordinary, ok := gif.(*tg.InputMediaUploadedDocument); !ok || ordinary.ForceFile || kind != "file" {
		t.Fatalf("default GIF upload changed: %+v %q", gif, kind)
	}
}
