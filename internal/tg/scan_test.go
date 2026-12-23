package tg

import (
	"context"
	"errors"
	"strconv"
	"sync"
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
		PeerID:  &tg.PeerChat{ChatID: 9},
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
	// A full page first, followed by the remaining rows through the ID floor.
	first := make([]tg.MessageClass, 0, scanPageSize)
	for id := scanPageSize + 5; id > 5; id-- {
		first = append(first, videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id)))
	}
	pages := [][]tg.MessageClass{
		first,
		{videoMessage(5, "مسلسل الهيبة الحلقة 5"), videoMessage(4, "مسلسل الهيبة الحلقة 4"), videoMessage(3, "مسلسل الهيبة الحلقة 3"), videoMessage(2, "مسلسل الهيبة الحلقة 2"), videoMessage(1, "مسلسل الهيبة الحلقة 1")},
	}
	want := scanPageSize + 5
	fetch := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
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
	// The retry resumes at the same offset without counting any row twice.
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
	if err := st.FinishVaultScan("chat:9", 10, 1, scanCursorKey("chat:9")); err != nil {
		t.Fatalf("watermark: %v", err)
	}
	m := &Manager{st: st}
	var sawMinID int
	fetch := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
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

// A full Telegram page can contain entries the catalogue does not index.
func TestVaultScanContinuesPastServiceAndEmptyRows(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st}
	peer := &tg.PeerChat{ChatID: 9}
	first := make([]tg.MessageClass, 0, scanPageSize)
	for id := 2*scanPageSize + 5; id > scanPageSize+7; id-- {
		msg := videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id))
		msg.PeerID = peer
		first = append(first, msg)
	}
	first = append(first, &tg.MessageService{ID: scanPageSize + 7, PeerID: peer}, &tg.MessageEmpty{ID: scanPageSize + 6})
	// This entire intermediate page is unavailable or service-only. It
	// must advance the raw cursor without counting as an indexed file.
	middle := make([]tg.MessageClass, 0, scanPageSize)
	for id := scanPageSize + 5; id >= 6; id-- {
		if id%2 == 0 {
			middle = append(middle, &tg.MessageEmpty{ID: id})
		} else {
			middle = append(middle, &tg.MessageService{ID: id, PeerID: peer})
		}
	}
	last := videoMessage(5, "مسلسل الهيبة الحلقة 5")
	last.PeerID = peer
	var offsets []int
	fetch := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		offsets = append(offsets, offsetID)
		var raw []tg.MessageClass
		switch offsetID {
		case 0:
			raw = first
		case scanPageSize + 6:
			raw = middle
		case 6:
			raw = []tg.MessageClass{last}
		case 5:
			raw = nil
		default:
			t.Fatalf("unexpected request with offset %d", offsetID)
		}
		return vaultHistoryRows(&tg.MessagesMessages{Messages: raw})
	}

	count, err := m.scanPages(t.Context(), "chat:9", 0, fetch, nil)
	items, readErr := st.VaultItems("chat:9")
	found := false
	for _, item := range items {
		found = found || item.MsgID == last.ID
	}
	if err != nil || readErr != nil || count != scanPageSize-1 || !found || len(offsets) != 4 {
		t.Fatalf("older indexed post was skipped: offsets=%v count=%d older=%v scan=%v db=%v", offsets, count, found, err, readErr)
	}
}

func TestVaultScanKeepsWatermarkWhenFullPageDoesNotAdvance(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const old = 10
	if err := st.FinishVaultScan("chat:9", old, 1, scanCursorKey("chat:9")); err != nil {
		t.Fatal(err)
	}
	first := make([]tg.MessageClass, 0, scanPageSize)
	for id := old + scanPageSize + 1; id > old+1; id-- {
		first = append(first, videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id)))
	}
	m := &Manager{st: st}
	calls := 0
	count, err := m.scanPages(t.Context(), "chat:9", old, func(_ context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		calls++
		if minID != old || (calls == 1 && offsetID != 0) || (calls == 2 && offsetID != old+2) || calls > 2 {
			t.Fatalf("unexpected requests: calls=%d offset=%d minimum=%d", calls, offsetID, minID)
		}
		return first, nil // Telegram repeats page 1 instead of advancing.
	}, nil)
	state, readErr := st.ScanStateOf("chat:9")
	if err == nil || readErr != nil || calls != 2 || count != scanPageSize || state.WatermarkID != old {
		t.Fatalf("stalled scan must leave watermark unchanged: calls=%d count=%d state=%+v scan=%v store=%v",
			calls, count, state, err, readErr)
	}
}

func TestVaultScanContinuesAfterAnAdvancingShortPage(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const watermark = 20
	if err := st.FinishVaultScan("chat:9", watermark, 0, scanCursorKey("chat:9")); err != nil {
		t.Fatal(err)
	}
	m := &Manager{st: st}
	var offsets []int
	count, err := m.scanPages(t.Context(), "chat:9", watermark, func(_ context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		offsets = append(offsets, offsetID)
		if minID != watermark {
			t.Fatalf("minimum ID = %d, want original watermark %d", minID, watermark)
		}
		switch offsetID {
		case 0:
			return []tg.MessageClass{videoMessage(26, "Glass Harbor S01E02")}, nil
		case 26:
			return []tg.MessageClass{videoMessage(24, "Glass Harbor S01E01")}, nil
		case 24:
			return nil, nil
		default:
			t.Fatalf("unexpected request at %d", offsetID)
			return nil, nil
		}
	}, nil)
	items, readErr := st.VaultItems("chat:9")
	state, stateErr := st.ScanStateOf("chat:9")
	older := false
	for _, item := range items {
		older = older || item.MsgID == 24
	}
	if err != nil || readErr != nil || stateErr != nil || len(offsets) != 3 || count != 2 || !older || state.WatermarkID != 26 {
		t.Fatalf("short page ended the scan too soon: offsets=%v indexed=%d older=%v watermark=%d scan=%v read=%v state=%v",
			offsets, count, older, state.WatermarkID, err, readErr, stateErr)
	}
}

func TestVaultScanRejectsOverlapAndReleasesOnCancellation(t *testing.T) {
	newManager := func() *Manager {
		st, err := store.Open(t.TempDir() + "/uno.db")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { st.Close() })
		return &Manager{st: st}
	}
	m, other := newManager(), newManager()
	ctx, cancel := context.WithCancel(t.Context())
	started, finished := make(chan struct{}), make(chan struct{})
	result := make(chan error, 1)
	t.Cleanup(func() {
		cancel()
		<-finished
	})
	go func() {
		defer close(finished)
		_, err := m.scanChannel(ctx, "chat:9", func(string) (vaultHistoryFetch, error) {
			return func(ctx context.Context, _, _ int) ([]tg.MessageClass, error) {
				close(started)
				<-ctx.Done()
				return nil, ctx.Err()
			}, nil
		}, nil)
		result <- err
	}()
	select {
	case <-started:
	case err := <-result:
		t.Fatalf("first scan finished before reaching history: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("first scan never reached history")
	}

	try := func(m *Manager, peer string, wantErr error, wantCount int) {
		t.Helper()
		prepared := false
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		defer cancel()
		count, err := m.scanChannel(ctx, peer, func(string) (vaultHistoryFetch, error) {
			prepared = true
			return func(context.Context, int, int) ([]tg.MessageClass, error) { return nil, nil }, nil
		}, nil)
		if !errors.Is(err, wantErr) || prepared != (wantErr == nil) || count != wantCount {
			t.Fatalf("scan for %s = count %d, prepared %v, err %v; want count %d, err %v",
				peer, count, prepared, err, wantCount, wantErr)
		}
	}
	try(m, "chat:9", ErrVaultScanBusy, 0)
	try(m, "chat:10", nil, 0)
	try(other, "chat:9", nil, 0)

	cancel()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatalf("interrupted scan returned %v", err)
	}
	try(m, "chat:9", nil, 0)
}

// A scan that runs out of budget keeps what it read, and the next one starts
// where it stopped and finishes the job. Without that, every attempt starts at
// the newest message and throws its work away, so a channel big enough to
// outlast the budget can never be read however fast one page is.
//
// The watermark is part of the same promise: the scan that finishes has to say
// that everything above it has been read, even the pages an earlier attempt
// read, or every scan after it re-reads those pages and the channel that needed
// a resume is re-read for good.
func TestAScanThatRunsOutOfBudgetResumesWhereItStopped(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	m := &Manager{st: st}

	// A channel of 300 messages answered the way Telegram answers: ids below
	// offsetID and above minID, newest first, at most one page at a time.
	type ask struct{ offset, min int }
	var mu sync.Mutex
	var asked []ask
	fetch := func(_ context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		mu.Lock()
		asked = append(asked, ask{offset: offsetID, min: minID})
		mu.Unlock()
		top := 300
		if offsetID > 0 {
			top = offsetID - 1
		}
		var rows []tg.MessageClass
		for id := top; id > minID && len(rows) < 100; id-- {
			rows = append(rows, videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id)))
		}
		return rows, nil
	}
	asks := func() []ask {
		mu.Lock()
		defer mu.Unlock()
		return append([]ask(nil), asked...)
	}

	// The first scan is cut off as its first page lands: the budget runs out.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	firstFetch := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		rows, err := fetch(ctx, offsetID, minID)
		cancel()
		return rows, err
	}
	scanned, err := m.scanPages(ctx, "chat:9", 0, firstFetch, nil)
	if err == nil {
		t.Fatal("a scan cut off by its budget reported success")
	}
	if scanned == 0 {
		t.Fatal("the first page's rows were not recorded before the budget ran out")
	}
	if items, err := st.VaultItems("chat:9"); err != nil || len(items) == 0 {
		t.Fatalf("the first page's work was thrown away with the scan: %d items, %v", len(items), err)
	}

	// The second scan continues below the page the first one reached.
	if _, err := m.scanPages(context.Background(), "chat:9", 0, fetch, nil); err != nil {
		t.Fatalf("the resumed scan did not finish: %v", err)
	}
	second := asks()
	if len(second) < 2 || second[0].offset != 0 {
		t.Fatalf("the first attempt asked for %+v, want one page from the top", second)
	}
	if second[1].offset != 201 {
		t.Fatalf("the resumed scan asked for offset %d first, want 201 - the page the first attempt stopped at", second[1].offset)
	}
	all, err := st.VaultItems("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 300 {
		t.Fatalf("the channel was read in two attempts and holds %d items, want 300", len(all))
	}
	state, err := st.ScanStateOf("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if !state.Complete {
		t.Fatal("the scan that reached the beginning did not record itself complete")
	}
	if state.WatermarkID != 300 {
		t.Fatalf("the finished scan left the watermark at %d, want 300 - the top page was read by the first attempt", state.WatermarkID)
	}
	if raw, ok := st.GetKV("vault-scan-cursor:chat:9"); ok && raw != "" {
		t.Fatalf("the resume cursor outlived the finished scan: %q", raw)
	}

	// A third scan has nothing left to do: it asks above the watermark and gets
	// an empty page, so the channel is not re-read.
	if _, err := m.scanPages(context.Background(), "chat:9", state.WatermarkID, fetch, nil); err != nil {
		t.Fatalf("the scan after a finished one failed: %v", err)
	}
	third := asks()[len(second):]
	if len(third) != 1 || third[0].offset != 0 || third[0].min != 300 {
		t.Fatalf("the scan after a finished one asked for %+v, want one request above minID 300", third)
	}
	if again, err := st.VaultItems("chat:9"); err != nil || len(again) != 300 {
		t.Fatalf("the scan after a finished one changed the vault: %d items, %v", len(again), err)
	}
}

// scanFetcher answers the way Telegram does - ids below offsetID and above
// minID, newest first, one page at a time - for a channel whose newest id is
// top, and records what it was asked for.
func scanFetcher(top *int, asked *[]int, mu *sync.Mutex) func(context.Context, int, int) ([]tg.MessageClass, error) {
	return func(_ context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		mu.Lock()
		*asked = append(*asked, offsetID)
		high := *top
		mu.Unlock()
		if offsetID > 0 {
			high = offsetID - 1
		}
		var rows []tg.MessageClass
		for id := high; id > minID && len(rows) < 100; id-- {
			rows = append(rows, videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id)))
		}
		return rows, nil
	}
}

// A scan cut off by its budget, then a restart, then a new post: the resumed
// scan finishes the backfill at the old top, and the post that arrived while it
// was paused is read exactly once by the next normal scan. Without that the
// channel either never finishes or re-reads its top on every scan.
func TestAResumedScanFinishesTheBackfillAndTheNewPostIsReadOnce(t *testing.T) {
	path := t.TempDir() + "/uno.db"
	st, err := store.Open(path)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	var mu sync.Mutex
	var asked []int
	top := 300
	fetch := scanFetcher(&top, &asked, &mu)
	asks := func() []int {
		mu.Lock()
		defer mu.Unlock()
		return append([]int(nil), asked...)
	}

	// The first attempt is cut off as its first page lands, and the app closes.
	ctx, cancel := context.WithCancel(context.Background())
	firstFetch := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		rows, err := fetch(ctx, offsetID, minID)
		cancel()
		return rows, err
	}
	if _, err := (&Manager{st: st}).scanPages(ctx, "chat:9", 0, firstFetch, nil); err == nil {
		t.Fatal("a scan cut off by its budget reported success")
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// The app starts again on the same database, and a new post arrives while
	// the scan is paused.
	reopened, err := store.Open(path)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer reopened.Close()
	m := &Manager{st: reopened}
	mu.Lock()
	top = 301
	asked = nil
	mu.Unlock()

	if _, err := m.scanPages(context.Background(), "chat:9", 0, fetch, nil); err != nil {
		t.Fatalf("the resumed scan did not finish after the restart: %v", err)
	}
	if got := asks(); len(got) == 0 || got[0] != 201 {
		t.Fatalf("after the restart the scan asked for %v first, want 201", got)
	}
	state, err := reopened.ScanStateOf("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if state.WatermarkID != 300 {
		t.Fatalf("the backfill finished with the watermark at %d, want 300: the post that arrived while paused belongs to the next scan", state.WatermarkID)
	}

	// The next normal scan reads the new post, once.
	mu.Lock()
	asked = nil
	mu.Unlock()
	if _, err := m.scanPages(context.Background(), "chat:9", state.WatermarkID, fetch, nil); err != nil {
		t.Fatalf("the scan after the backfill failed: %v", err)
	}
	if got := asks(); len(got) != 1 || got[0] != 0 {
		t.Fatalf("the scan after the backfill asked for %v, want one request from the top", got)
	}
	items, err := reopened.VaultItems("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	read := false
	for _, it := range items {
		if it.MsgID == 301 {
			read = true
		}
	}
	if !read {
		t.Fatal("the post that arrived while paused was not read by the scan after the backfill")
	}
}

// A cursor left behind by a crash between the watermark and the clear would
// start the next scan at a floor the committed watermark has moved past. It is
// stale, and it is ignored rather than resumed.
func TestAStaleCursorIsNotResumed(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st}
	var mu sync.Mutex
	var asked []int
	top := 300
	fetch := scanFetcher(&top, &asked, &mu)

	// The scan finished and committed its watermark, and a cursor from the
	// attempt before it was left behind by the crash between the two writes.
	if err := st.FinishVaultScan("chat:9", 300, 0, scanCursorKey("chat:9")); err != nil {
		t.Fatal(err)
	}
	if err := st.PutKV(scanCursorKey("chat:9"), "201:0:300"); err != nil {
		t.Fatal(err)
	}

	if _, err := m.scanPages(context.Background(), "chat:9", 300, fetch, nil); err != nil {
		t.Fatalf("the scan failed: %v", err)
	}
	mu.Lock()
	got := append([]int(nil), asked...)
	mu.Unlock()
	if len(got) == 0 || got[0] != 0 {
		t.Fatalf("a stale cursor was resumed: the scan asked for %v first, want 0", got)
	}
}

// A page is reported only after its place is saved. The report tells the reader
// whether pressing again would continue, so a report that ran first would say
// "no" for a page whose place is saved a moment later - and a scan cut off in
// between would have told them the opposite of what the paused answer says.
func TestAPageIsReportedAfterItsPlaceIsSaved(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st}
	var mu sync.Mutex
	var asked []int
	top := 300
	fetch := scanFetcher(&top, &asked, &mu)
	var reports []string
	_, err = m.scanPages(context.Background(), "chat:9", 0, fetch, func(int) {
		raw, _ := st.GetKV(scanCursorKey("chat:9"))
		reports = append(reports, raw)
	})
	if err != nil {
		t.Fatalf("the scan failed: %v", err)
	}
	if len(reports) < 2 {
		t.Fatalf("the scan reported %d pages, want one per page", len(reports))
	}
	for i, raw := range reports {
		if raw == "" {
			t.Fatalf("report %d fired before the page's place was saved", i)
		}
	}
}
