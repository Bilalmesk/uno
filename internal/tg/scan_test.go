package tg

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/store"
)

func videoMessage(id int, caption string) *tg.Message {
	doc := &tg.Document{
		ID:         int64(9000 + id),
		AccessHash: 1,
		Size:       1024,
		Attributes: []tg.DocumentAttributeClass{
			&tg.DocumentAttributeFilename{FileName: "episode.mkv"},
		},
	}
	return &tg.Message{
		ID:      id,
		Message: caption,
		Media:   &tg.MessageMediaDocument{Document: doc},
	}
}

// A throttle in the middle of a scan is a wait, not the end of the scan. The
// stub answers FLOOD_WAIT once and then serves the rest, and the scan has to
// finish with every post recorded and the watermark moved.
func TestAScanSurvivesAFloodWaitAndFinishes(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	m := &Manager{st: st}
	calls := 0
	// A full page first, because a short page means the end of the history: the
	// walk only asks for another page when it got a full one.
	first := make([]*tg.Message, 0, scanPageSize)
	for id := scanPageSize + 5; id > 5; id-- {
		first = append(first, videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id)))
	}
	pages := [][]*tg.Message{
		first,
		{videoMessage(5, "مسلسل الهيبة الحلقة 5"), videoMessage(4, "مسلسل الهيبة الحلقة 4"), videoMessage(3, "مسلسل الهيبة الحلقة 3"), videoMessage(2, "مسلسل الهيبة الحلقة 2"), videoMessage(1, "مسلسل الهيبة الحلقة 1")},
	}
	want := scanPageSize + 5
	fetch := func(ctx context.Context, offsetID, minID int) ([]*tg.Message, error) {
		calls++
		if calls == 2 {
			// The second request is throttled. The scan must wait and ask again.
			return nil, tgerr.New(420, "FLOOD_WAIT_0")
		}
		if calls == 1 {
			return pages[0], nil
		}
		return pages[1], nil
	}

	start := time.Now()
	scanned, err := m.scanPages(context.Background(), "chat:9", 0, fetch, nil)
	if err != nil {
		t.Fatalf("the scan gave up on a throttle: %v", err)
	}
	// The retried page is processed again, so the counter counts it twice; what
	// matters is that every post is recorded exactly once and the walk finished.
	if scanned != want {
		t.Fatalf("scanned %d posts, want %d", scanned, want)
	}
	if calls != 3 {
		t.Fatalf("the throttled page was not retried exactly once (calls=%d)", calls)
	}
	if elapsed := time.Since(start); elapsed < 100*time.Millisecond {
		t.Fatalf("the scan did not wait at all (%s)", elapsed)
	}

	items, err := st.VaultItems("chat:9")
	if err != nil {
		t.Fatalf("items: %v", err)
	}
	if len(items) != want {
		t.Fatalf("%d rows recorded, want %d", len(items), want)
	}
	state, _ := st.ScanStateOf("chat:9")
	if state.WatermarkID != want || !state.Complete {
		t.Fatalf("watermark is %+v, want %d and complete", state, want)
	}
	// The pause was written down, so a restart does not start hammering again.
	if _, ok := st.GetKV(floodKey); !ok {
		t.Fatal("the flood pause was not recorded")
	}
}

// A channel already scanned is not read again: the watermark stops the walk.
func TestAScanResumesFromTheWatermark(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	if err := st.SetScanWatermark("chat:9", 10, 1, true); err != nil {
		t.Fatalf("watermark: %v", err)
	}
	m := &Manager{st: st}
	var sawMinID int
	fetch := func(ctx context.Context, offsetID, minID int) ([]*tg.Message, error) {
		sawMinID = minID
		return nil, nil
	}
	if _, err := m.scanPages(context.Background(), "chat:9", 10, fetch, nil); err != nil {
		t.Fatalf("scan: %v", err)
	}
	if sawMinID != 10 {
		t.Fatalf("the scan asked from %d, want the watermark 10", sawMinID)
	}
}
