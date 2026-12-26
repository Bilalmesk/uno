package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/store"
)

// A 20,000-message Vault scan has to finish inside the 240-second request budget
// internal/server/vault.go gives it. What this test drives is the work: the
// caption parse, the Vault item writes and the SQLite reads and commits, one
// page at a time, with the network replaced by a fake that answers immediately
// and the gap between pages removed. It is a guard against that work growing,
// not a measurement of the real budget - a real scan also waits out the pace and
// whatever Telegram's flood gate asks for, which no change here shortens.
//
// The scan runs under a deadline equal to the budget it has to fit, so a scan
// that could not finish in time fails the way the server would fail it, rather
// than finishing late and being compared to a number afterwards.
//
// The measurement that reports where the time goes, with the pacing left in, is
// scan_measure_20k_test.go behind the measure tag.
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
	st, err := store.Open(t.TempDir() + "/scan.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()
	// This manager's own gap, not a package-wide one: another test running beside
	// this one keeps the pace it expects.
	m := &Manager{st: st, pace: time.Nanosecond}
	m.state, m.self = StateReady, &Self{ID: 2}

	pages := 0
	fetch := func(_ context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		pages++
		return budgetPage(offsetID, minID), nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), budgetCeiling)
	defer cancel()
	start := time.Now()
	scanned, err := m.scanChannel(ctx, budgetPeer,
		func(string) (vaultHistoryFetch, error) { return fetch, nil }, nil)
	elapsed := time.Since(start)
	if errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("the scan did not finish inside the %s budget it has to fit", budgetCeiling)
	}
	if err != nil {
		t.Fatalf("scan: %v", err)
	}
	// Exactly one page per 100 messages: a page asked for twice, or a page skipped,
	// shows up here before it shows up in a wall clock.
	if want := budgetTotal / scanPageSize; pages != want {
		t.Fatalf("read %d pages, want %d (%d messages at %d a page)", pages, want, budgetTotal, scanPageSize)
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
	if state.ScannedRows != budgetTotal {
		t.Fatalf("the run counted %d rows, want %d: the count is the finishing run's parsed rows, added to the channel's total", state.ScannedRows, budgetTotal)
	}
	t.Logf("20k scan: %.2fs of parse and SQLite work over %d pages, %.1fms a page, inside a %s deadline (network faked, pacing removed)",
		elapsed.Seconds(), pages, float64(elapsed.Milliseconds())/float64(pages), budgetCeiling)
}
