package tg

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A Vault scan of a 20,000-message channel has to fit the 240-second request
// budget internal/server/vault.go gives it, and the way it can stop fitting is
// the work per page: a parse that got slower, a store write that grew, a commit
// that started taking the same page twice.
//
// The gap between pages is removed here, because 200 pages of deliberate waiting
// is not something any change to this code can shorten: what is measured is the
// work. The ceiling is set well above what the work costs on a slow runner and
// well below the request budget, so it fails on a real regression and not on a
// busy machine.
//
// The 20,000-message measurement that also reports where the time goes, with the
// pacing left in, is scan_measure_20k_test.go behind the measure tag.
const (
	budgetTotal   = 20000
	budgetPeer    = "channel:56"
	budgetChatID  = 56
	budgetCeiling = 120 * time.Second
)

func budgetMessage(id int) tg.MessageClass {
	series := fmt.Sprintf("Series %02d", id%37)
	season := id%3 + 1
	episode := id%40 + 1
	quality := [3]string{"1080p", "720p", "480p"}[id%3]
	caption := fmt.Sprintf("%s S%02dE%02d %s", series, season, episode, quality)
	name := fmt.Sprintf("%s.S%02dE%02d.%s.mkv", series, season, episode, quality)
	doc := &tg.Document{
		ID:         int64(600000 + id),
		AccessHash: 1,
		Size:       int64(700000000 + id),
		Attributes: []tg.DocumentAttributeClass{
			&tg.DocumentAttributeFilename{FileName: name},
		},
	}
	return &tg.Message{
		ID:      id,
		PeerID:  &tg.PeerChannel{ChannelID: budgetChatID},
		Message: caption,
		Media:   &tg.MessageMediaDocument{Document: doc},
	}
}

// budgetPage is one history answer: at most scanPageSize rows, newest first,
// strictly below offsetID and strictly above minID, which is the shape the scan
// walks.
func budgetPage(offsetID, minID int) []tg.MessageClass {
	upper := offsetID
	if upper == 0 {
		upper = budgetTotal + 1
	}
	rows := make([]tg.MessageClass, 0, scanPageSize)
	for id := upper - 1; id > minID && len(rows) < scanPageSize; id-- {
		rows = append(rows, budgetMessage(id))
	}
	return rows
}

func TestVaultScan20kFitsTheRequestBudget(t *testing.T) {
	old := scanPace
	scanPace = 0
	defer func() { scanPace = old }()

	st, err := store.Open(t.TempDir() + "/scan.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	m := &Manager{st: st}
	m.state, m.self = StateReady, &Self{ID: 2}

	pages := 0
	fetch := func(_ context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		pages++
		return budgetPage(offsetID, minID), nil
	}
	start := time.Now()
	scanned, err := m.scanChannel(context.Background(), budgetPeer,
		func(string) (vaultHistoryFetch, error) { return fetch, nil }, nil)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("scan: %v", err)
	}
	if scanned != budgetTotal {
		t.Fatalf("scanned %d rows, want %d: a caption that stopped parsing would make this a store-only measurement", scanned, budgetTotal)
	}
	state, err := st.ScanStateOf(budgetPeer)
	if err != nil {
		t.Fatalf("state: %v", err)
	}
	if !state.Complete || state.WatermarkID != budgetTotal {
		t.Fatalf("state = watermark %d complete %v, want %d and complete", state.WatermarkID, state.Complete, budgetTotal)
	}
	if raw, ok := st.GetKV(scanCursorKey(budgetPeer)); ok && raw != "" {
		t.Fatalf("a finished scan left its cursor behind: %q", raw)
	}
	if m.HasScanCheckpoint(budgetPeer) {
		t.Fatalf("a finished scan still reports a checkpoint")
	}
	if elapsed > budgetCeiling {
		t.Fatalf("the scan took %.1fs, over the %s ceiling: the work per page has regressed against a %.0fs request budget",
			elapsed.Seconds(), budgetCeiling, 240.0)
	}
	t.Logf("20k scan: %.2fs, %d pages, %.1fms a page, ceiling %s", elapsed.Seconds(), pages,
		float64(elapsed.Milliseconds())/float64(pages), budgetCeiling)
}
