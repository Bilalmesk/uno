package download

import (
	"fmt"
	"path/filepath"
	"strings"
)

// Where a download lands and what it is called, which is a separate question
// from the file's identity on disk. The identity (FileKey) keeps two downloads
// apart; these names are what a person sees in their folder, and they follow
// the owner's rules:
//
//   - a series gets a folder named after the series, and each episode inside it
//     is "The Gift S01E02.mp4" - series, season, episode, extension;
//   - a film goes straight into the download folder as "The Gift.mp4", with no
//     folder of its own;
//   - a video that did not come through the Vault keeps the name it arrived
//     with, and is never called "video".

// EpisodeName is "The Gift S01E02.mp4". The numbers are zero padded to two
// digits because that is what sorts correctly in a file list and what every
// player recognises; a season or an episode beyond ninety-nine keeps all of its
// digits rather than being truncated.
func EpisodeName(series string, season, episode int, ext string) string {
	name := strings.TrimSpace(series)
	if name == "" {
		// No series name means no name: an invented "Episode" would look like
		// a real one and hide that the scan found nothing. The caller keeps the
		// name the file arrived with instead.
		return ""
	}
	if season < 0 {
		season = 0
	}
	if episode < 0 {
		episode = 0
	}
	return SafeFile(fmt.Sprintf("%s S%02dE%02d", name, season, episode), ext)
}

// MovieName is "The Gift.mp4", with no folder of its own.
func MovieName(title, ext string) string {
	name := strings.TrimSpace(title)
	if name == "" {
		// A file called "Movie.mp4" is the app inventing a name for a film it
		// could not identify. An empty result tells the caller to keep the name
		// the file arrived with, which is a real answer.
		return ""
	}
	return SafeFile(name, ext)
}

// PlainName is the name a file arrived with. A message that carries no name at
// all gets one built from the media id rather than the word "video", because a
// folder full of files called video.mp4 is a folder a person cannot use.
func PlainName(fileName, mediaID, ext string) string {
	name := strings.TrimSpace(fileName)
	// The extension is decided once, from the extension the file arrived with.
	// "clip.mp4" must not become "clip.mp4.mp4".
	if base, arrived := splitExt(name); arrived != "" {
		name, ext = base, arrived
	}
	if name == "" || strings.EqualFold(name, "video") || strings.EqualFold(name, "audio") {
		key := FileKey(mediaID, 0)
		name = "telegram-" + strings.TrimPrefix(key, "media-")
	}
	return SafeFile(name, ext)
}

// SeriesDir is the series' own folder inside the download folder.
func SeriesDir(root, series string) string {
	if strings.TrimSpace(series) == "" {
		// An unknown series gets no folder of its own rather than one called
		// "Series", which would collect unrelated films in one place.
		return root
	}
	return filepath.Join(root, SafeFile(strings.TrimSpace(series), ""))
}

// MovieDir is the download folder itself: a film gets no folder of its own.
func MovieDir(root string) string { return root }

// SafeFile makes one name that Windows will accept, and keeps the extension.
//
// A name that a filesystem refuses is worse than an ugly name: the download
// fails after the bytes have already been fetched. So every character Windows
// reserves becomes a hyphen, trailing dots and spaces are dropped (Windows
// silently loses them, which makes a file that cannot be found again), and a
// name that is nothing but reserved characters falls back to a placeholder
// rather than to an empty string.
func SafeFile(name, ext string) string {
	cleaned := SafeName(name)
	cleaned = strings.TrimRight(cleaned, ". ")
	if cleaned == "" {
		cleaned = "file"
	}
	return cleaned + CleanExt(ext)
}

// CleanExt returns an extension with a leading dot, in lower case, or nothing
// when there is no usable one.
func CleanExt(ext string) string {
	ext = strings.TrimSpace(ext)
	ext = strings.TrimPrefix(ext, ".")
	ext = SafeName(ext)
	ext = strings.Trim(ext, ". ")
	if ext == "" {
		return ""
	}
	return "." + strings.ToLower(ext)
}

// splitExt separates a trailing extension from a file name, so the extension is
// not doubled and a name like "S01E02.mp4" keeps its own extension.
func splitExt(name string) (string, string) {
	idx := strings.LastIndex(name, ".")
	if idx <= 0 || idx == len(name)-1 {
		return name, ""
	}
	tail := name[idx+1:]
	if len(tail) > 5 || strings.ContainsAny(tail, " /\\") {
		return name, ""
	}
	for _, r := range tail {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9') {
			return name, ""
		}
	}
	return name[:idx], name[idx:]
}
