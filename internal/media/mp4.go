// Package media reads the few facts about an uploaded file that Telegram needs
// in order to lay it out: a video's pixel size and duration.
//
// Telegram classifies an upload by the attributes attached to it, not by the
// mime type the sender claims. A video sent without DocumentAttributeVideo is
// stored and shown as an animation, which is what a GIF is. The attributes need
// the pixel size, so the size has to be read from the bytes.
package media

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
)

// ErrNoMetadata means the bytes are not a container this package can read, or
// they carry no video track. Callers must not treat it as a zero size.
var ErrNoMetadata = errors.New("no readable video metadata")

// Video is what a video container states about itself. Both fields come from
// the file; nothing here is estimated.
type Video struct {
	Width    int
	Height   int
	Duration int // seconds, rounded down
}

// moovLimit bounds how much of a moov box is held in memory. A real moov is a
// few kilobytes; this only stops a malformed file from being read whole.
const moovLimit = 16 << 20

// maxBoxes bounds how many boxes are walked at one level. A file with a million
// empty top-level boxes is cheap to write and expensive to read, and the walk
// runs before an upload is admitted, so the work has a ceiling rather than
// being proportional to whatever the file claims.
const maxBoxes = 512

// ProbeMP4 reads the pixel size and duration of an ISO base media (MP4/MOV)
// file without reading the media data: it walks the top-level boxes and only
// loads moov.
func ProbeMP4(path string) (Video, error) {
	return ProbeMP4Context(context.Background(), path)
}

// ProbeMP4Context is ProbeMP4 that stops when the caller's context does: the
// probe runs before an upload is admitted, and a cancelled send should not wait
// for a file walk to finish.
func ProbeMP4Context(ctx context.Context, path string) (Video, error) {
	f, err := os.Open(path)
	if err != nil {
		return Video{}, err
	}
	defer f.Close()
	size, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return Video{}, err
	}
	moov, err := findBox(ctx, f, size, 0, 0, "moov")
	if err != nil {
		return Video{}, err
	}
	if len(moov) == 0 {
		return Video{}, ErrNoMetadata
	}
	video, err := readMoov(ctx, moov)
	if err != nil {
		return Video{}, err
	}
	if video.Width <= 0 || video.Height <= 0 {
		return Video{}, ErrNoMetadata
	}
	return video, nil
}

// findBox returns the payload of the first box of the wanted type among the
// children of the given range. A moov box is loaded into memory; any other box
// is skipped by seeking, so an mdat of any size costs nothing.
func findBox(ctx context.Context, f *os.File, size, offset, depth int64, want string) ([]byte, error) {
	if depth > 4 {
		return nil, ErrNoMetadata
	}
	for walked := 0; offset < size; walked++ {
		// The cap is the number of boxes, not one more than it: the check is
		// before the box is read, so exactly maxBoxes boxes are walked and the
		// next one is refused.
		if walked >= maxBoxes {
			return nil, ErrNoMetadata
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		var header [8]byte
		if _, err := f.ReadAt(header[:], offset); err != nil {
			if errors.Is(err, io.EOF) {
				return nil, ErrNoMetadata
			}
			return nil, err
		}
		boxLen := int64(binary.BigEndian.Uint32(header[:4]))
		kind := string(header[4:8])
		body := offset + 8
		switch boxLen {
		case 1:
			// A 64-bit length follows the type.
			var wide [8]byte
			if _, err := f.ReadAt(wide[:], offset+8); err != nil {
				return nil, ErrNoMetadata
			}
			boxLen = int64(binary.BigEndian.Uint64(wide[:]))
			body = offset + 16
		case 0:
			// The box runs to the end of the file.
			boxLen = size - offset
		}
		// Written as a subtraction so a length near the top of the range cannot
		// overflow into a box that looks like it fits.
		if boxLen < body-offset || boxLen > size-offset {
			return nil, ErrNoMetadata
		}
		payload := boxLen - (body - offset)
		if kind == want {
			if payload > moovLimit {
				return nil, ErrNoMetadata
			}
			buf := make([]byte, payload)
			if _, err := f.ReadAt(buf, body); err != nil {
				return nil, ErrNoMetadata
			}
			return buf, nil
		}
		offset += boxLen
	}
	return nil, nil
}

// readMoov walks the moov payload. The duration comes from mvhd; the size from
// the first track header that states a non-zero size, which is the video track
// in a normal file.
func readMoov(ctx context.Context, moov []byte) (Video, error) {
	top, err := children(ctx, moov)
	if err != nil {
		return Video{}, err
	}
	var video Video
	found := false
	for _, box := range top {
		switch box.kind {
		case "mvhd":
			if seconds, ok := mvhdDuration(box.body); ok {
				video.Duration = seconds
			}
		case "trak":
			if found {
				continue
			}
			w, h, ok, err := videoTrackSize(ctx, box.body)
			if err != nil {
				return Video{}, err
			}
			if ok {
				video.Width, video.Height, found = w, h, true
			}
		}
	}
	if !found {
		return Video{}, ErrNoMetadata
	}
	return video, nil
}

// videoTrackSize reads one track's size, but only when the track says it is
// video. A track header alone is not evidence: a subtitle or timecode track can
// carry a non-zero display size, and taking the first one that does would
// measure something that is not the picture.
func videoTrackSize(ctx context.Context, trak []byte) (int, int, bool, error) {
	parts, err := children(ctx, trak)
	if err != nil {
		return 0, 0, false, err
	}
	var tkhd []byte
	handler := ""
	for _, part := range parts {
		switch part.kind {
		case "tkhd":
			tkhd = part.body
		case "mdia":
			mdia, err := children(ctx, part.body)
			if err != nil {
				return 0, 0, false, err
			}
			for _, inner := range mdia {
				if inner.kind == "hdlr" && len(inner.body) >= 12 {
					handler = string(inner.body[8:12])
				}
			}
		}
	}
	if handler != "vide" || tkhd == nil {
		return 0, 0, false, nil
	}
	w, h, ok := tkhdSize(tkhd)
	if !ok {
		return 0, 0, false, nil
	}
	return w, h, true, nil
}

type box struct {
	kind string
	body []byte
}

// children splits a payload into its boxes. A box that cannot be framed ends the
// parse with an error rather than returning what happened to fit: half a moov
// parsed as if it were whole is how a size gets read from the wrong place.
func children(ctx context.Context, payload []byte) ([]box, error) {
	var boxes []box
	for len(payload) > 0 {
		if len(payload) < 8 {
			return nil, ErrNoMetadata
		}
		if len(boxes) >= maxBoxes {
			return nil, ErrNoMetadata
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		boxLen := int64(binary.BigEndian.Uint32(payload[:4]))
		kind := string(payload[4:8])
		body := int64(8)
		switch boxLen {
		case 1:
			if len(payload) < 16 {
				return nil, ErrNoMetadata
			}
			boxLen = int64(binary.BigEndian.Uint64(payload[8:16]))
			body = 16
		case 0:
			boxLen = int64(len(payload))
		}
		if boxLen < body || boxLen > int64(len(payload)) {
			return nil, ErrNoMetadata
		}
		boxes = append(boxes, box{kind: kind, body: payload[body:boxLen]})
		payload = payload[boxLen:]
	}
	return boxes, nil
}

// mvhdDuration returns the movie duration in whole seconds.
func mvhdDuration(body []byte) (int, bool) {
	if len(body) < 20 {
		return 0, false
	}
	version := body[0]
	if version == 1 {
		if len(body) < 32 {
			return 0, false
		}
		timescale := binary.BigEndian.Uint32(body[20:24])
		duration := binary.BigEndian.Uint64(body[24:32])
		if timescale == 0 {
			return 0, false
		}
		return int(duration / uint64(timescale)), true
	}
	timescale := binary.BigEndian.Uint32(body[12:16])
	duration := binary.BigEndian.Uint32(body[16:20])
	if timescale == 0 {
		return 0, false
	}
	return int(duration / timescale), true
}

// tkhdSize returns the track's display size. Both fields are 16.16 fixed point.
func tkhdSize(body []byte) (int, int, bool) {
	var tail int
	switch {
	case len(body) == 0:
		return 0, 0, false
	case body[0] == 1:
		tail = 4 + 8 + 8 + 4 + 4 + 8 + 8 + 2 + 2 + 2 + 2 + 36
	default:
		tail = 4 + 4 + 4 + 4 + 4 + 4 + 8 + 2 + 2 + 2 + 2 + 36
	}
	if len(body) < tail+8 {
		return 0, 0, false
	}
	w := int(binary.BigEndian.Uint32(body[tail : tail+4]))
	h := int(binary.BigEndian.Uint32(body[tail+4 : tail+8]))
	return w >> 16, h >> 16, true
}
