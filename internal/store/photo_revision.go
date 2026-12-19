package store

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
)

// StampPhotoRevision derives a stable, renderer-safe revision from the exact
// Telegram photo ID and advertised variants. A caption edit or a renewed file
// reference does not replace the picture. This is a cache key, not permission.
func (m *Message) StampPhotoRevision() {
	m.PhotoRevision = ""
	if m.MediaKind != "photo" {
		return
	}
	var photo struct {
		Photo    int64  `json:"photo_id"`
		Document int64  `json:"doc_id"`
		Thumb    string `json:"thumb_type"`
		Preview  string `json:"preview_type"`
		Missing  bool   `json:"missing"`
	}
	if json.Unmarshal([]byte(m.MediaJSON), &photo) != nil || (photo.Photo == 0) == (photo.Document == 0) || photo.Missing {
		return
	}
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d:%d:%q:%q", photo.Photo, photo.Document, photo.Thumb, photo.Preview)))
	m.PhotoRevision = fmt.Sprintf("%x", sum[:16])
}
