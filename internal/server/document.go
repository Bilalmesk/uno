package server

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"uno/internal/download"
	"uno/internal/store"
	"uno/internal/tg"
)

// Only the core resolves a message to a path. Never take a launch target from JS.
func (s *Server) handleDocument(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer   string `json:"peer"`
		ID     int    `json:"msg_id"`
		Action string `json:"action"`
		Job    int64  `json:"job"`
	}
	if decode(r, &req) != nil || !validDialogActionPeer(req.Peer) || req.ID <= 0 {
		fail(w, 400, errors.New("Invalid document."))
		return
	}
	info, err := tg.ChatFile(s.st, req.Peer, req.ID)
	if err != nil {
		fail(w, 404, errors.New("Document unavailable."))
		return
	}
	name := strings.TrimRight(download.SafeName(info.Name), " .")
	if name == "" {
		name = "Document"
	}
	key := fmt.Sprintf("chat:%s:%d", MediaID(req.Peer, req.ID), info.DocID)
	if req.Action == "download" {
		dir, err := s.vaultDownloadDir()
		if err != nil {
			fail(w, 409, err)
			return
		}
		path := download.Path(filepath.Join(dir, "chat"), key, 0, name, "")
		if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			fail(w, 409, err)
			return
		}
		req.Job, err = s.st.EnqueueDownload(store.Download{MediaID: key, Variant: tg.ChatDocument, FileID: info.DocID, PeerKey: req.Peer, MsgID: req.ID, Size: info.Size, FileName: name, Path: path})
		if err != nil {
			fail(w, 500, err)
			return
		}
	}
	dl, ok, err := s.st.GetDownload(req.Job)
	if err != nil || !ok || dl.MediaID != key || dl.Variant != tg.ChatDocument || dl.Size != info.Size || dl.FileID != info.DocID {
		fail(w, 409, errors.New("Download this document again."))
		return
	}
	if req.Action != "download" {
		path := strings.TrimSuffix(dl.Path, ".part")
		stat, err := os.Lstat(path)
		if dl.State != store.DownloadDone || err != nil || !stat.Mode().IsRegular() || stat.Size() != dl.Size || !filepath.IsAbs(path) || filepath.Base(path) != dl.FileName {
			if dl.State == store.DownloadDone && os.IsNotExist(err) {
				_ = s.st.DeleteDownload(dl.ID)
			}
			fail(w, 409, errors.New("Download this document again."))
			return
		}
		if err = documentAction(req.Action, path); err != nil {
			fail(w, 400, err)
			return
		}
	}
	writeJSON(w, 200, map[string]any{"download": dl})
}

// Unknown associations, scripts and installers always need consent.
func needsConsent(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".txt", ".png", ".jpeg", ".jpg", ".webp", ".gif", ".pdf", ".mp3", ".mp4", ".wav", ".zip", ".pptx", ".docx", ".xlsx":
		return false
	}
	return true
}
