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
// syntax: no separators, no leading dots, nothing that resolves upwards.
func SafeName(name string) string {
	name = strings.TrimSpace(name)
	name = strings.Map(func(r rune) rune {
		switch r {
		case '/', '\\', ':', '*', '?', '"', '<', '>', '|':
			return '-'
		}
		// Control characters are illegal in a Windows name and a caption can
		// carry one, most often an invisible right-to-left mark's neighbour.
		if r < 0x20 || r == 0x7f {
			return '-'
		}
		return r
	}, name)
	name = strings.TrimLeft(name, ".- ")
	if len([]rune(name)) > 120 {
		name = string([]rune(name)[:120])
	}
	// Windows refuses these names outright, with or without an extension, and
	// no amount of quoting gets around it: a film called "Nul" would fail after
	// its bytes had already been fetched. The name keeps its meaning with one
	// character in front rather than becoming an error the person cannot read.
	if reservedName(name) {
		name = "_" + name
	}
	return name
}

// reservedName reports whether Windows would refuse this name. The comparison
// is on the stem, because "CON.mp4" is refused exactly as "CON" is.
func reservedName(name string) bool {
	stem := name
	if i := strings.IndexByte(stem, '.'); i >= 0 {
		stem = stem[:i]
	}
	stem = strings.ToUpper(strings.TrimRight(stem, " "))
	switch stem {
	case "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5",
		"COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5",
		"LPT6", "LPT7", "LPT8", "LPT9":
		return true
	}
	return false
}
