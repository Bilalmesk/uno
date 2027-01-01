package media

import (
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
