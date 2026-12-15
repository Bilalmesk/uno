package diag

import (
	"regexp"
	"strconv"
	"strings"
)

// A paste leaves this machine. An error string from Telegram can quote the
// media URL it failed on, and that URL carries an access hash: the same value
// that lets anyone holding it fetch the file. The same goes for a file
// reference and for a session string quoted in an error. None of that belongs
// in a bundle that gets pasted into a chat window.
//
// Redaction keeps what makes a failure diagnosable, the words and the error
// class, and masks the rest: URLs keep their host and lose their path, opaque
// tokens keep their length, and long decimal ids are replaced whole.
var (
	// A URL, whole. The path of a media URL is where the access hash lives.
	urlPattern = regexp.MustCompile(`(?i)\b(?:https?|tg)://[^\s"'<>]+`)
	// An opaque token: a base64 file reference, a session string, a hex hash.
	// It has to contain a digit to count, so a long word stays a word.
	tokenPattern = regexp.MustCompile(`[A-Za-z0-9_\-+/]{24,}={0,2}`)
	// A decimal id or access hash. Twelve digits is longer than any size, count
	// or timestamp this core prints.
	numberPattern = regexp.MustCompile(`\b\d{12,}\b`)
)

// Redact masks what must not travel in a paste.
func Redact(s string) string {
	if s == "" {
		return s
	}
	s = urlPattern.ReplaceAllStringFunc(s, func(u string) string {
		i := strings.Index(u, "://")
		if i <= 0 {
			return "<redacted url>"
		}
		rest := u[i+3:]
		host := rest
		if j := strings.IndexAny(rest, "/?#"); j >= 0 {
			host = rest[:j]
		}
		if host == "" {
			return "<redacted url>"
		}
		return u[:i+3] + host + "/<redacted>"
	})
	s = tokenPattern.ReplaceAllStringFunc(s, func(t string) string {
		if !strings.ContainsAny(t, "0123456789") {
			return t
		}
		return "<redacted " + strconv.Itoa(len(t)) + " chars>"
	})
	s = numberPattern.ReplaceAllString(s, "<redacted id>")
	return maskPaths(s)
}

// maskPaths removes an absolute path from the text. A local I/O failure names
// the file it could not open, and that name can be a chat's own: a photo saved
// under a contact's name. The operation and the reason stay; the path goes.
func maskPaths(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		start := pathStart(s, i)
		if start < 0 {
			b.WriteString(s[i:])
			break
		}
		b.WriteString(s[i:start])
		b.WriteString("<redacted path>")
		i = pathStop(s, start)
	}
	return b.String()
}

// pathStart finds the next absolute path: a slash, or a drive letter and a
// separator, where a path can begin. A slash inside a URL is not a path start,
// because the character before it is part of the scheme or host.
func pathStart(s string, i int) int {
	for ; i < len(s); i++ {
		if i > 0 && strings.IndexByte(" \t\"'([{=,;", s[i-1]) < 0 {
			continue
		}
		if s[i] == '/' && i+1 < len(s) && s[i+1] != '/' && s[i+1] != ' ' {
			return i
		}
		if i+2 < len(s) && (s[i] >= 'a' && s[i] <= 'z' || s[i] >= 'A' && s[i] <= 'Z') &&
			s[i+1] == ':' && (s[i+2] == '\\' || s[i+2] == '/') {
			return i
		}
	}
	return -1
}

// pathStop is where the path ends: a colon and a space before the reason, a
// quote, a bracket, a comma or the end of the text.
func pathStop(s string, start int) int {
	for i := start + 1; i < len(s); i++ {
		switch s[i] {
		case ':', '"', '\'', '\n', '<', '>', '|', ')', ']', ',':
			if s[i] == ':' && i+1 < len(s) && s[i+1] != ' ' {
				continue
			}
			return i
		}
	}
	return len(s)
}
