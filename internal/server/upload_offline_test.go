package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

func TestUploadWithoutTelegramClient(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	// A cached conversation can still be displayed while a client is absent.
	if err := st.UpsertPeer(store.Peer{Key: "user:1", Kind: store.KindUser, ID: 1}); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{}
	manager := tg.New(dir, cfg, st, nil) // Never starts or contacts Telegram.
	handler := New(cfg, dir, st, manager, nil, nil).Handler()

	var form bytes.Buffer
	writer := multipart.NewWriter(&form)
	if err := writer.WriteField("peer", "user:1"); err != nil {
		t.Fatal(err)
	}
	file, err := writer.CreateFormFile("file", "fixture.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write([]byte("fixture")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	multi := httptest.NewRequest(http.MethodPost, "/api/upload", &form)
	multi.Header.Set("Content-Type", writer.FormDataContentType())
	native := httptest.NewRequest(http.MethodPost, "/api/upload-b64",
		strings.NewReader(`{"peer":"user:1","filename":"fixture.txt","data_b64":"Zml4dHVyZQ=="}`))

	for _, req := range []*http.Request{multi, native} {
		t.Run(req.URL.Path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			var result struct {
				Code    string `json:"code"`
				NotSent bool   `json:"not_sent"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
				t.Fatalf("invalid response: %v; %s", err, rec.Body.String())
			}
			if rec.Code != http.StatusServiceUnavailable || result.Code != "upload_offline" || !result.NotSent {
				t.Fatalf("expected explicit pre-send offline refusal, got %d %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestUploadReplyKeepsKnownAndUncertainDeliveryDistinct(t *testing.T) {
	for _, tt := range []struct {
		name    string
		err     error
		status  int
		code    string
		notSent bool
	}{
		{"staging failed", fmt.Errorf("%w: %w", tg.ErrUploadNotSubmitted, errors.New("private synthetic staging path")),
			http.StatusBadGateway, "upload_not_submitted", true},
		{"final response lost", errors.New("synthetic upstream response lost"), http.StatusBadGateway, "", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			failUpload(rec, tt.err)
			var result struct {
				Code    string `json:"code"`
				NotSent bool   `json:"not_sent"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if rec.Code != tt.status || result.Code != tt.code || result.NotSent != tt.notSent {
				t.Fatalf("unexpected delivery metadata: status=%d result=%+v", rec.Code, result)
			}
			if strings.Contains(rec.Body.String(), "private synthetic staging path") {
				t.Fatal("the pre-send message disclosed raw error details")
			}
		})
	}
}
