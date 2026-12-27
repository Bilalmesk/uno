package tg

import (
	"errors"
	"testing"
)

// The untouched state: a person who never opens the section gets what Telegram
// Desktop ships, not zeros.
func TestAutoDownloadDefaults(t *testing.T) {
	m := ghostManager(t)
	got := m.AutoDownload()
	want := DefaultAutoDownload()
	if got != want {
		t.Fatalf("fresh account has %+v, want %+v", got, want)
	}
	if !want.Photos || !want.Videos || want.Files || !want.Voice || want.LimitMB != 10 {
		t.Fatalf("the defaults themselves are %+v, want photos/videos/voice on, files off, 10 MB", want)
	}
	// A value that cannot be read is the ordinary client, not "everything".
	if err := m.st.PutKV(autoDownloadKey, "{not json"); err != nil {
		t.Fatal(err)
	}
	if got := m.AutoDownload(); got != want {
		t.Fatalf("an unreadable value gave %+v, want the defaults", got)
	}
}

func TestAutoDownloadRoundTrip(t *testing.T) {
	m := ghostManager(t)
	want := AutoDownloadRules{Photos: false, Videos: true, Files: true, Voice: false, LimitMB: 25}
	if err := m.SetAutoDownload(want); err != nil {
		t.Fatal(err)
	}
	if got := m.AutoDownload(); got != want {
		t.Fatalf("read back %+v, want %+v", got, want)
	}
}

func TestAutoDownloadRefusesALimitThatIsNotOne(t *testing.T) {
	m := ghostManager(t)
	for _, limit := range []int{0, -1, maxAutoDownloadMB + 1} {
		rules := DefaultAutoDownload()
		rules.LimitMB = limit
		if err := m.SetAutoDownload(rules); !errors.Is(err, ErrAutoDownloadInvalid) {
			t.Errorf("limit %d: got %v, want ErrAutoDownloadInvalid", limit, err)
		}
	}
	// And the stored value is untouched by a refused save.
	if got := m.AutoDownload(); got != DefaultAutoDownload() {
		t.Fatalf("a refused save changed the rules to %+v", got)
	}
}

// The gate itself: each row, and the boundary the limit draws.
func TestAutoDownloadGate(t *testing.T) {
	const mb = int64(1_000_000)
	def := DefaultAutoDownload()
	for _, tc := range []struct {
		name  string
		rules AutoDownloadRules
		kind  string
		size  int64
		want  bool
	}{
		{"a photo inside the limit", def, AutoDownloadPhoto, 5 * mb, true},
		{"a photo exactly at the limit", def, AutoDownloadPhoto, 10 * mb, true},
		{"a photo past the limit", def, AutoDownloadPhoto, 10*mb + 1, false},
		{"a video inside the limit", def, AutoDownloadVideo, 9 * mb, true},
		{"a video past the limit", def, AutoDownloadVideo, 11 * mb, false},
		{"a file waits for a click by default", def, AutoDownloadFile, 1 * mb, false},
		{"a file arrives when the row is on and inside the limit", AutoDownloadRules{Files: true, LimitMB: 10}, AutoDownloadFile, 4 * mb, true},
		{"a file past the limit waits, even with its row on", AutoDownloadRules{Files: true, LimitMB: 10}, AutoDownloadFile, 500 * mb, false},
		{"a voice note arrives", def, AutoDownloadVoice, 2 * mb, true},
		{"photos off means no photo", AutoDownloadRules{Videos: true, Voice: true, LimitMB: 10}, AutoDownloadPhoto, 1 * mb, false},
		{"a size Telegram did not give is not a small size", def, AutoDownloadPhoto, 0, false},
		{"a size Telegram did not give is still refused when the row is off", AutoDownloadRules{LimitMB: 10}, AutoDownloadPhoto, 0, false},
		{"a kind no row names is never fetched", def, "sticker", 1 * mb, false},
	} {
		if got := tc.rules.Allows(tc.kind, tc.size); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}
