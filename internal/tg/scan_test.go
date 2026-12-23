package tg

import (
	"context"
	"errors"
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
	if err := st.SetScanWatermark("chat:9", 10, 1, true); err != nil {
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
	if err := st.SetScanWatermark("chat:9", old, 1, true); err != nil {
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
	if err := st.SetScanWatermark("chat:9", watermark, 0, true); err != nil {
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
// where it stopped. Without that, every attempt starts at the newest message and
// throws its work away, so a channel big enough to outlast the budget can never
// be read however fast one page is.
func TestAScanThatRunsOutOfBudgetResumesWhereItStopped(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	m := &Manager{st: st}

	page := func(high, low int) []tg.MessageClass {
		rows := make([]tg.MessageClass, 0, high-low+1)
		for id := high; id >= low; id-- {
			rows = append(rows, videoMessage(id, "مسلسل الهيبة الحلقة "+strconv.Itoa(id)))
		}
		return rows
	}
	serve := func(offsetID int) []tg.MessageClass {
		switch {
		case offsetID == 0:
			return page(300, 201)
		case offsetID == 201:
			return page(200, 101)
		case offsetID == 101:
			return page(100, 1)
		}
		return nil
	}

	// The first scan is cut off as its first page lands: the budget runs out.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	firstFetch := func(ctx context.Context, offsetID, _ int) ([]tg.MessageClass, error) {
		rows := serve(offsetID)
		cancel()
		return rows, nil
	}
	scanned, err := m.scanPages(ctx, "chat:9", 0, firstFetch, nil)
	if err == nil {
		t.Fatal("a scan cut off by its budget reported success")
	}
	if scanned == 0 {
		t.Fatal("the first page's rows were not recorded before the budget ran out")
	}
	items, err := st.VaultItems("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if len(items) == 0 {
		t.Fatal("the first page's work was thrown away with the scan")
	}

	// The second scan must start below the page the first one reached, not at
	// the newest message.
	var asked []int
	fetch := func(_ context.Context, offsetID, _ int) ([]tg.MessageClass, error) {
		asked = append(asked, offsetID)
		return serve(offsetID), nil
	}
	if _, err := m.scanPages(context.Background(), "chat:9", 0, fetch, nil); err != nil {
		t.Fatalf("the resumed scan did not finish: %v", err)
	}
	if len(asked) == 0 || asked[0] == 0 {
		t.Fatalf("the resumed scan started at the top again: %v", asked)
	}
	if asked[0] != 201 {
		t.Fatalf("the resumed scan started at %d, want 201 - the page the first scan stopped at", asked[0])
	}
	if want := []int{201, 101}; len(asked) != 2 || asked[0] != want[0] || asked[1] != want[1] {
		t.Fatalf("the resumed scan asked for %v, want %v", asked, want)
	}
	all, err := st.VaultItems("chat:9")
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 300 {
		t.Fatalf("the channel was read in two attempts and holds %d items, want 300", len(all))
	}
	state, _ := st.ScanStateOf("chat:9")
	if !state.Complete {
		t.Fatal("the scan that reached the beginning did not record itself complete")
	}
	// Nothing left to resume, so the next scan is a normal one from the top.
	if raw, ok := st.GetKV("vault-scan-cursor:chat:9"); ok && raw != "" {
		t.Fatalf("the resume cursor outlived the finished scan: %q", raw)
	}
}
