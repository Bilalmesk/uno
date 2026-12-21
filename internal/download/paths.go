package download

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"strings"
)

// Path is where one file goes on disk.
//
// The directory is the file's identity, not its name, because a channel's
// captions repeat: two different episodes called "الحلقة 1" at the same quality
// are two downloads, and without an identity in the path they would be two jobs
// writing one file. The name stays in the file name, for the person.
func Path(dir, mediaID string, fileID int64, name, variant string) string {
	return filepath.Join(dir, FileKey(mediaID, fileID), SafeName(name)+Suffix(variant))
}

// FileKey is the stable identity of one file.
//
// The Telegram document id is the right key when the caller knows it: a message
// id changes when a channel re-posts, and keying on it would download the same
// episode twice under two names. When the id is not known, the media id is
// hashed instead, which is still unique per post.
func FileKey(mediaID string, fileID int64) string {
	if fileID != 0 {
		return fmt.Sprintf("doc-%d", fileID)
	}
	sum := sha256.Sum256([]byte(mediaID))
	return "media-" + hex.EncodeToString(sum[:8])
}

// Suffix marks a file as still being written, and carries the quality so two
// variants never collide.
func Suffix(variant string) string {
	variant = SafeName(variant)
	if variant == "" {
		return ".part"
	}
	return "." + variant + ".part"
}

// SafeName keeps a name that came from a caption out of the filesystem's
// syntax: no separators, no leading dots, nothing that resolves upwards. A
// literal ".." is collapsed as well, so no segment can name a parent folder.
func SafeName(name string) string {
	name = strings.TrimSpace(name)
	name = strings.Map(func(r rune) rune {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|', 0:
			return '-'
		}
		return r
	}, name)
	name = strings.TrimLeft(name, ".- ")
	if len([]rune(name)) > 120 {
		name = string([]rune(name)[:120])
	}
	return strings.ReplaceAll(name, "..", "-")
}
