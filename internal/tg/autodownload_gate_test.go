package tg

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A manager holding one video message, with a downloader that counts what it is
// asked to do and never fetches anything.
func gateManager(t *testing.T, kind string, size int64) (*Manager, *int) {
	t.Helper()
	m := ghostManager(t)
	m.dir = t.TempDir()
	// A video with a preview carries a thumb size on the wire, and without one
	// a thumbnail request is answered from the preview rules rather than by
	// fetching the whole file - which would make this fixture test the preview
	// rule instead of the auto-download gate.
	info := MediaInfo{Kind: kind, DocID: 333, AccessHash: 444, DC: 2, Size: size, Mime: "video/mp4", Name: "clip.mp4", ThumbType: "m"}
	raw, err := json.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.st.UpsertMessage(store.Message{
		PeerKey: "channel:901", MsgID: 5, MediaKind: kind, MediaJSON: string(raw),
	}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	m.downloadMedia = func(tg.InputFileLocationClass) (*downloader.Builder, error) {
		calls++
		return nil, errors.New("the test downloader was asked to fetch")
	}
	return m, &calls
}

// The rules are asked before anything is fetched: a refused automatic request
// must not reach the downloader at all. This is the case that fails if the gate
// is skipped or placed after the fetch, because the counter would move.
func TestAutoDownloadRefusesBeforeFetching(t *testing.T) {
	m, calls := gateManager(t, "video", 12_000_000) // 12 MB against a 10 MB limit
	rules := DefaultAutoDownload()
	if err := m.SetAutoDownload(rules); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); !errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatalf("an automatic request past the limit gave %v, want ErrAutoDownloadRefused", err)
	}
	if *calls != 0 {
		t.Fatalf("the downloader was asked %d times, want 0: a refused request must not fetch", *calls)
	}
}

// A request nobody made automatically is never refused: a click is a person
// asking for that file, whatever the rules say about unasked media.
func TestAClickIsNotRefusedByTheRules(t *testing.T) {
	m, calls := gateManager(t, "video", 12_000_000)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFile(context.Background(), "channel:901", 5, false); errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatal("a click was refused by the auto-download rules")
	}
	if *calls != 1 {
		t.Fatalf("the downloader was asked %d times, want 1: a click reaches the fetch", *calls)
	}
}

// A thumbnail is never refused: a chat with no pictures is not what these rules
// are for, and a card needs its preview to be a card.
func TestAThumbnailIsNeverRefused(t *testing.T) {
	// A document with a thumb size, not a video: a video preview needs a live
	// session before it fetches anything, which would make this a test of the
	// session rather than of the gate. What is under test is that a thumbnail
	// request is not refused and does reach the downloader.
	m, calls := gateManager(t, "file", 12_000_000)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, true, ""); errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatal("a thumbnail was refused by the auto-download rules")
	}
	if *calls != 1 {
		t.Fatalf("the downloader was asked %d times, want 1: a thumbnail is fetched", *calls)
	}
}

// And a request inside the rules fetches, so the gate is not simply refusing
// everything.
func TestAnAutomaticRequestInsideTheRulesFetches(t *testing.T) {
	m, calls := gateManager(t, "video", 4_000_000)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatal("a 4 MB video was refused against a 10 MB limit")
	}
	if *calls != 1 {
		t.Fatalf("the downloader was asked %d times, want 1", *calls)
	}
}

// Files are off by default, so an automatic document fetch waits for a click
// even when it is tiny.
func TestFilesWaitForAClickByDefault(t *testing.T) {
	m, calls := gateManager(t, "file", 1_000)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); !errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatalf("a file was fetched automatically: %v", err)
	}
	if *calls != 0 {
		t.Fatalf("the downloader was asked %d times, want 0", *calls)
	}
}

// An unknown size is not a small size. Nothing is fetched automatically when
// Telegram did not say how big it is, whatever the kind's row says.
func TestAnUnknownSizeIsNotFetchedAutomatically(t *testing.T) {
	m, calls := gateManager(t, "video", 0)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); !errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatalf("an unknown-size video answered %v, want the rules to refuse it", err)
	}
	if *calls != 0 {
		t.Fatalf("the downloader was asked %d times for a file of unknown size", *calls)
	}
	// And a click is still a person asking for it.
	if _, _, err := m.MediaFile(context.Background(), "channel:901", 5, false); errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatal("a click was refused because the size is unknown")
	}
}

// A kind no rule names stays click-to-fetch: the panel never offered to control
// it, so it cannot become the one automatic fetch nothing bounds.
func TestAKindWithNoRuleIsNotFetchedAutomatically(t *testing.T) {
	m, calls := gateManager(t, "sticker", 12_000)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); !errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatalf("a kind with no rule answered %v, want the rules to refuse it", err)
	}
	if *calls != 0 {
		t.Fatalf("the downloader was asked %d times for a kind with no rule", *calls)
	}
}

// Files and voice pay the byte limit too: the promise is a bounded fetch for
// every kind that fetches, not a limit that stops short of two of them.
func TestFilesAndVoicePayTheByteLimit(t *testing.T) {
	for _, kind := range []string{"file", "voice"} {
		m, calls := gateManager(t, kind, 12_000_000)
		if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
			t.Fatal(err)
		}
		if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); !errors.Is(err, ErrAutoDownloadRefused) {
			t.Fatalf("%s: a 12 MB %s answered %v against a 10 MB limit, want a refusal", kind, kind, err)
		}
		if *calls != 0 {
			t.Fatalf("%s: the downloader was asked %d times past the limit", kind, *calls)
		}
	}
}

// A refused automatic fetch writes nothing: no file, no partial, no row that a
// later reader could mistake for media this client actually holds.
func TestARefusalWritesNothing(t *testing.T) {
	m, calls := gateManager(t, "video", 12_000_000)
	if err := m.SetAutoDownload(DefaultAutoDownload()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.MediaFileAuto(context.Background(), "channel:901", 5, false, ""); !errors.Is(err, ErrAutoDownloadRefused) {
		t.Fatalf("a 12 MB video against a 10 MB limit answered %v, want a refusal", err)
	}
	if *calls != 0 {
		t.Fatalf("the downloader was asked %d times for a refused fetch", *calls)
	}
	entries, err := os.ReadDir(filepath.Join(m.dir, "media"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("a refused fetch left %d entries in the media directory", len(entries))
	}
}

// The rules are the account's own: they are stored in that account's database,
// and a second account is not handed the first one's answer.
func TestTheRulesAreTheAccountsOwn(t *testing.T) {
	first, _ := gateManager(t, "video", 4_000_000)
	second, _ := gateManager(t, "video", 4_000_000)
	rules := DefaultAutoDownload()
	rules.LimitMB = 25
	rules.Files = true
	if err := first.SetAutoDownload(rules); err != nil {
		t.Fatal(err)
	}
	if got := second.AutoDownload(); got != DefaultAutoDownload() {
		t.Fatalf("a second account inherited %+v, want the defaults %+v", got, DefaultAutoDownload())
	}
	if got := first.AutoDownload(); got.LimitMB != 25 || !got.Files {
		t.Fatalf("the first account lost its own rules: %+v", got)
	}
}
