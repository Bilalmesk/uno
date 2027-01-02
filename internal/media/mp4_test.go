package media

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// fixture is a real two-second 32x16 h264 file written by ffmpeg, kept as bytes
// rather than built in the test so the parser is measured against a container an
// encoder produced, not one this package assembled.
func fixture(t *testing.T) string {
	t.Helper()
	return filepath.Join("testdata", "tiny32x16.mp4")
}

func TestProbeMP4ReadsRealFile(t *testing.T) {
	got, err := ProbeMP4(fixture(t))
	if err != nil {
		t.Fatalf("probe: %v", err)
	}
	if got.Width != 32 || got.Height != 16 {
		t.Fatalf("size = %dx%d, want 32x16", got.Width, got.Height)
	}
	if got.Duration != 2 {
		t.Fatalf("duration = %d, want 2", got.Duration)
	}
}

// A file that is not a video must not report a size. A caller that reads a zero
// as a real measurement would send a video laid out at 0x0.
func TestProbeMP4RefusesNonVideo(t *testing.T) {
	path := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(path, []byte("not a container"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := ProbeMP4(path); !errors.Is(err, ErrNoMetadata) {
		t.Fatalf("err = %v, want ErrNoMetadata", err)
	}
}

// A truncated moov must fail rather than report a partial size.
func TestProbeMP4RefusesTruncated(t *testing.T) {
	raw, err := os.ReadFile(fixture(t))
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	path := filepath.Join(t.TempDir(), "cut.mp4")
	if err := os.WriteFile(path, raw[:len(raw)/3], 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, err := ProbeMP4(path); !errors.Is(err, ErrNoMetadata) {
		t.Fatalf("err = %v, want ErrNoMetadata", err)
	}
}

// The version 1 track header places its size at a different offset, and a file
// written that way must still be measured.
func TestTkhdSizeVersionOne(t *testing.T) {
	body := make([]byte, 96)
	body[0] = 1
	binary.BigEndian.PutUint32(body[88:92], 1280<<16)
	binary.BigEndian.PutUint32(body[92:96], 720<<16)
	w, h, ok := tkhdSize(body)
	if !ok || w != 1280 || h != 720 {
		t.Fatalf("size = %dx%d ok=%v, want 1280x720", w, h, ok)
	}
}

// box frames a payload as a container box.
func mkbox(kind string, payload ...[]byte) []byte {
	body := bytes.Join(payload, nil)
	out := make([]byte, 8, 8+len(body))
	binary.BigEndian.PutUint32(out[:4], uint32(8+len(body)))
	copy(out[4:8], kind)
	return append(out, body...)
}

// tkhd builds a track header with the given size at version 0.
func tkhdOf(width, height int) []byte {
	body := make([]byte, 84)
	binary.BigEndian.PutUint32(body[76:80], uint32(width)<<16)
	binary.BigEndian.PutUint32(body[80:84], uint32(height)<<16)
	return mkbox("tkhd", body)
}

// hdlr names the track's handler: vide for a picture, soun for sound.
func hdlr(handler string) []byte {
	body := make([]byte, 24)
	copy(body[8:12], handler)
	return mkbox("hdlr", body)
}

func trak(handler string, width, height int) []byte {
	return mkbox("trak", tkhdOf(width, height), mkbox("mdia", hdlr(handler)))
}

func movie(traks ...[]byte) []byte {
	mvhdBody := make([]byte, 20)
	binary.BigEndian.PutUint32(mvhdBody[12:16], 1000) // timescale
	binary.BigEndian.PutUint32(mvhdBody[16:20], 4000) // duration
	parts := append([][]byte{mkbox("mvhd", mvhdBody)}, traks...)
	return append(mkbox("ftyp", []byte("isom")), mkbox("moov", parts...)...)
}

func writeBytes(t *testing.T, data []byte) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "synthetic.mp4")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	return path
}

// The first track that states a size is not the video track: an audio track can
// carry a non-zero display size, and measuring it would lay the picture out at
// the wrong shape. The track whose handler says vide is the one that counts.
func TestProbeMP4UsesTheVideoTrackNotTheFirstSizedOne(t *testing.T) {
	got, err := ProbeMP4(writeBytes(t, movie(trak("soun", 640, 480), trak("vide", 1280, 720))))
	if err != nil {
		t.Fatalf("probe: %v", err)
	}
	if got.Width != 1280 || got.Height != 720 {
		t.Fatalf("size = %dx%d, want the video track's 1280x720", got.Width, got.Height)
	}
	if got.Duration != 4 {
		t.Fatalf("duration = %d, want 4", got.Duration)
	}
}

// A file with no video track has no picture to lay out, however sized its other
// tracks look.
func TestProbeMP4RefusesAFileWithNoVideoTrack(t *testing.T) {
	if _, err := ProbeMP4(writeBytes(t, movie(trak("soun", 640, 480)))); !errors.Is(err, ErrNoMetadata) {
		t.Fatalf("err = %v, want ErrNoMetadata", err)
	}
}

// Half a moov is not a smaller moov: a box that runs past its parent ends the
// parse instead of being read as if it fitted.
func TestProbeMP4RefusesAMalformedChild(t *testing.T) {
	bad := mkbox("moov", tkhdOf(32, 16), []byte{0, 0, 0, 200, 't', 'r', 'a', 'k'})
	if _, err := ProbeMP4(writeBytes(t, append(mkbox("ftyp", []byte("isom")), bad...))); !errors.Is(err, ErrNoMetadata) {
		t.Fatalf("err = %v, want ErrNoMetadata", err)
	}
}

// The box cap is exact. A file with one more top-level box than the cap is
// refused, and the same file one box under it is read, so the promise in the
// comment is the behaviour rather than a number nobody tested.
func TestProbeMP4BoxCapIsExact(t *testing.T) {
	filler := func(n int) [][]byte {
		boxes := make([][]byte, n)
		for i := range boxes {
			boxes[i] = mkbox("free", []byte("x"))
		}
		return boxes
	}
	// movie() is two top-level boxes, so the filler is the rest of the cap.
	under := append(filler(maxBoxes-2), movie(trak("vide", 64, 32)))
	if _, err := ProbeMP4(writeBytes(t, bytes.Join(under, nil))); err != nil {
		t.Fatalf("a file at the cap was refused: %v", err)
	}
	over := append(filler(maxBoxes-1), movie(trak("vide", 64, 32)))
	if _, err := ProbeMP4(writeBytes(t, bytes.Join(over, nil))); !errors.Is(err, ErrNoMetadata) {
		t.Fatalf("a file one box over the cap gave %v, want ErrNoMetadata", err)
	}
}

// A cancelled send does not finish the walk.
func TestProbeMP4StopsWhenCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := ProbeMP4Context(ctx, fixture(t)); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
}
