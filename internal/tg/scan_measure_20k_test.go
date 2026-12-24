//go:build measure

// This file is a measurement, not a behavioural test. It answers one question:
// how long does a Vault scan of a 20,000-message channel take against the
// 240-second request budget in internal/server/vault.go, and where does the
// time go?
//
// It drives the shipped path (scanChannel -> scanChannelScoped -> scanPagesScoped)
// with the network layer replaced by a stub that returns each page immediately,
// so the pacing, the per-page commits, the resume cursor and the final
// FinishVaultScan are exactly the ones the app runs.
//
// It changes no production code and writes nothing outside its temporary
// stores. Run it explicitly:
//
//	go test -tags measure ./internal/tg -run TestMeasureVaultScan20k -v -timeout 30m
package tg

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/gotd/td/tg"

	"uno/internal/catalog"
	"uno/internal/store"
)

const (
	measureTotal  = 20000
	measurePeer   = "channel:55"
	measureChatID = 55
	measureBudget = 240 * time.Second
)

// measureMessage is one channel post shaped like a real Vault post: a series
// caption plus a document whose file name repeats the same facts.
func measureMessage(id int) tg.MessageClass {
	series := fmt.Sprintf("Series %02d", id%37)
	season := id%3 + 1
	episode := id%40 + 1
	quality := [3]string{"1080p", "720p", "480p"}[id%3]
	caption := fmt.Sprintf("%s S%02dE%02d %s", series, season, episode, quality)
	name := fmt.Sprintf("%s.S%02dE%02d.%s.mkv", series, season, episode, quality)
	doc := &tg.Document{
		ID:         int64(500000 + id),
		AccessHash: 1,
		Size:       int64(700000000 + id),
		Attributes: []tg.DocumentAttributeClass{
			&tg.DocumentAttributeFilename{FileName: name},
		},
	}
	return &tg.Message{
		ID:      id,
		PeerID:  &tg.PeerChannel{ChannelID: measureChatID},
		Message: caption,
		Media:   &tg.MessageMediaDocument{Document: doc},
	}
}

// measurePage is one Telegram history answer: at most scanPageSize rows, newest
// first, strictly below offsetID and strictly above minID.
func measurePage(offsetID, minID int) []tg.MessageClass {
	upper := offsetID
	if upper == 0 {
		upper = measureTotal + 1
	}
	rows := make([]tg.MessageClass, 0, scanPageSize)
	for id := upper - 1; id > minID && len(rows) < scanPageSize; id-- {
		rows = append(rows, measureMessage(id))
	}
	return rows
}

type pageClock struct {
	start time.Time // fetch entered
	end   time.Time // fetch returned
	done  time.Time // rows for this page committed (progress callback)
}

// TestMeasureVaultScan20k measures the 20,000-message scan.
func TestMeasureVaultScan20k(t *testing.T) {
	if it := catalog.Parse("Series 07 S01E05 1080p", "Series.07.S01E05.1080p.mkv"); it.Kind == catalog.KindUnknown {
		t.Fatalf("the fixture caption does not parse as a Vault item: %+v", it)
	}

	// ---- Run A: the shipped call shape, progress nil, as the server calls it.
	stA, err := store.Open(t.TempDir() + "/a.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer stA.Close()
	mA := &Manager{st: stA}
	mA.state, mA.self = StateReady, &Self{ID: 2}

	pagesA := 0
	fetchA := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		pagesA++
		return measurePage(offsetID, minID), nil
	}
	startA := time.Now()
	scannedA, errA := mA.scanChannel(context.Background(), measurePeer,
		func(string) (vaultHistoryFetch, error) { return fetchA, nil }, nil)
	elapsedA := time.Since(startA)
	if errA != nil {
		t.Fatalf("run A: scan failed: %v", errA)
	}
	if scannedA != measureTotal {
		t.Fatalf("run A: scanned %d rows, want %d (a parse failure would make this a store-only measurement)", scannedA, measureTotal)
	}
	stateA, err := stA.ScanStateOf(measurePeer)
	if err != nil {
		t.Fatalf("run A: state: %v", err)
	}
	curA, okA := stA.GetKV(scanCursorKey(measurePeer))
	t.Logf("A wall_clock=%.3fs pages=%d scanned=%d per_page=%dms budget=%.0fs headroom=%.1fs",
		elapsedA.Seconds(), pagesA, scannedA, elapsedA.Milliseconds()/int64(pagesA),
		measureBudget.Seconds(), measureBudget.Seconds()-elapsedA.Seconds())
	t.Logf("A end_state watermark=%d complete=%v scanned_rows=%d cursor_raw=%q cursor_present=%v checkpoint=%v",
		stateA.WatermarkID, stateA.Complete, stateA.ScannedRows, curA, okA, mA.HasScanCheckpoint(measurePeer))

	// ---- Run B: identical, instrumented to split the per-page cost.
	stB, err := store.Open(t.TempDir() + "/b.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer stB.Close()
	mB := &Manager{st: stB}
	mB.state, mB.self = StateReady, &Self{ID: 2}

	clocks := make([]pageClock, 0, measureTotal/scanPageSize)
	pageIndex := 0
	// What the store held when each page was requested: the committed watermark
	// and the resume cursor the previous page left behind.
	type pageObs struct {
		watermark int
		complete  bool
		cursorOK  bool
		offset    int
		minID     int
		newest    int
	}
	obs := make([]pageObs, 0, measureTotal/scanPageSize)

	fetchB := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		now := time.Now()
		if pageIndex < len(clocks) {
			clocks[pageIndex].start = now
		} else {
			clocks = append(clocks, pageClock{start: now})
		}
		state, err := stB.ScanStateOf(measurePeer)
		if err != nil {
			return nil, err
		}
		raw, _ := stB.GetKV(scanCursorKey(measurePeer))
		cur, ok := parseScanCursor(raw)
		obs = append(obs, pageObs{watermark: state.WatermarkID, complete: state.Complete,
			cursorOK: ok, offset: cur.offset, minID: cur.minID, newest: cur.newest})
		pageIndex++
		rows := measurePage(offsetID, minID)
		clocks[pageIndex-1].end = time.Now()
		return rows, nil
	}
	progressB := func(scanned int) {
		clocks[pageIndex-1].done = time.Now()
	}

	startB := time.Now()
	scannedB, errB := mB.scanChannel(context.Background(), measurePeer,
		func(string) (vaultHistoryFetch, error) { return fetchB, nil }, progressB)
	elapsedB := time.Since(startB)
	if errB != nil {
		t.Fatalf("run B: scan failed: %v", errB)
	}
	if scannedB != measureTotal {
		t.Fatalf("run B: scanned %d rows, want %d", scannedB, measureTotal)
	}

	// ---- Decompose run B.
	var fetchSum, rowSum, cursorSum, paceSum, finish time.Duration
	paceGaps := 0
	for i, c := range clocks {
		if c.start.IsZero() || c.end.IsZero() || c.done.IsZero() {
			t.Fatalf("page %d was not timed (start=%v end=%v done=%v)", i+1, c.start, c.end, c.done)
		}
		fetchSum += c.end.Sub(c.start)
		rowSum += c.done.Sub(c.end) // page rows committed by the scan itself
		if i+1 < len(clocks) {
			next := clocks[i+1].start
			// The cursor commit and the scanPace gap both sit between the
			// progress callback and the next request.
			cursorSum += next.Sub(c.done) - scanPace
			paceSum += scanPace
			paceGaps++
		}
	}
	finish = elapsedB - fetchSum - rowSum - cursorSum - paceSum

	pagesB := len(clocks)
	perPage := elapsedB / time.Duration(pagesB)
	t.Logf("B wall_clock=%.3fs pages=%d per_page=%dms", elapsedB.Seconds(), pagesB, perPage.Milliseconds())
	t.Logf("B split pacing=%.3fs (%d gaps x %s, %.1f%%) rows_commit=%.3fs (%.1fms/page, %.1f%%) cursor_commit=%.3fs (%.2fms/page, %.1f%%) fetch_stub=%.3fs (%.2fms/page, %.1f%%) finish=%.3fs (%.1f%%)",
		paceSum.Seconds(), paceGaps, scanPace, 100*paceSum.Seconds()/elapsedB.Seconds(),
		rowSum.Seconds(), float64(rowSum.Milliseconds())/float64(pagesB), 100*rowSum.Seconds()/elapsedB.Seconds(),
		cursorSum.Seconds(), float64(cursorSum.Milliseconds())/float64(pagesB), 100*cursorSum.Seconds()/elapsedB.Seconds(),
		fetchSum.Seconds(), float64(fetchSum.Milliseconds())/float64(pagesB), 100*fetchSum.Seconds()/elapsedB.Seconds(),
		finish.Seconds(), 100*finish.Seconds()/elapsedB.Seconds())

	// ---- Watermark and resume cursor per page.
	advancedCursor := 0
	watermarkMoved := 0
	lastWatermark := -1
	for i, o := range obs {
		if i > 0 && o.cursorOK && o.offset != obs[i-1].offset {
			advancedCursor++
		}
		if lastWatermark >= 0 && o.watermark != lastWatermark {
			watermarkMoved++
		}
		lastWatermark = o.watermark
	}
	lastObs := obs[len(obs)-1]
	t.Logf("B per_page_cursor pages_with_cursor_advanced=%d/%d committed_watermark_moved_during_scan=%d (watermark seen at last request=%d complete=%v)",
		advancedCursor, len(obs)-1, watermarkMoved, lastObs.watermark, lastObs.complete)
	stateB, _ := stB.ScanStateOf(measurePeer)
	rawB, presentB := stB.GetKV(scanCursorKey(measurePeer))
	t.Logf("B end_state watermark=%d complete=%v scanned_rows=%d cursor_raw=%q cursor_present=%v checkpoint=%v",
		stateB.WatermarkID, stateB.Complete, stateB.ScannedRows, rawB, presentB, mB.HasScanCheckpoint(measurePeer))

	// ---- Run C: the same channel with the request budget cut short, which is
	// what a real 240-second expiry looks like, to see whether the work is kept.
	stC, err := store.Open(t.TempDir() + "/c.db")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer stC.Close()
	mC := &Manager{st: stC}
	mC.state, mC.self = StateReady, &Self{ID: 2}
	// The expiry is controlled rather than timed: the context is cancelled from
	// the fetch once a fixed number of pages have been committed, so C always
	// stops on the same committed-page boundary. A wall-clock budget made the
	// stop depend on how fast the runner was - at 60 seconds it never fired at
	// all, and at 20 it stopped wherever the machine happened to be.
	const commitPagesC = 40
	pagesC := 0
	ctxC, cancelC := context.WithCancel(context.Background())
	defer cancelC()
	fetchC := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		if pagesC >= commitPagesC {
			// Every earlier page is already committed; the cancel lands between
			// pages, which is where a real expiry lands too.
			cancelC()
			return nil, ctx.Err()
		}
		pagesC++
		return measurePage(offsetID, minID), nil
	}
	startC := time.Now()
	scannedC, errC := mC.scanChannel(ctxC, measurePeer,
		func(string) (vaultHistoryFetch, error) { return fetchC, nil }, nil)
	elapsedC := time.Since(startC)
	if !errors.Is(errC, context.Canceled) {
		t.Fatalf("run C: want the controlled expiry to stop the scan, got %v", errC)
	}
	if pagesC != commitPagesC {
		t.Fatalf("run C: committed %d pages, want exactly %d before the expiry", pagesC, commitPagesC)
	}
	stateC, _ := stC.ScanStateOf(measurePeer)
	rawC, presentC := stC.GetKV(scanCursorKey(measurePeer))
	curC, okC := parseScanCursor(rawC)
	t.Logf("C deadline_run elapsed=%.3fs pages=%d scanned=%d err=%v watermark=%d complete=%v cursor_raw=%q parsed=%v offset=%d min=%d newest=%d checkpoint=%v",
		elapsedC.Seconds(), pagesC, scannedC, errC, stateC.WatermarkID, stateC.Complete, rawC, okC, curC.offset, curC.minID, curC.newest,
		mC.HasScanCheckpoint(measurePeer))
	if !okC || !presentC {
		t.Fatalf("run C: the budget expiry left no resumable cursor (raw=%q ok=%v)", rawC, okC)
	}

	// ---- Run D: the next press, on the same store, must continue below the
	// page it stopped on instead of starting at the top.
	var firstOffsetD, firstMinD = -1, -1
	pagesD := 0
	fetchD := func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		if firstOffsetD < 0 {
			firstOffsetD, firstMinD = offsetID, minID
		}
		pagesD++
		return measurePage(offsetID, minID), nil
	}
	startD := time.Now()
	scannedD, errD := mC.scanChannel(context.Background(), measurePeer,
		func(string) (vaultHistoryFetch, error) { return fetchD, nil }, nil)
	elapsedD := time.Since(startD)
	if errD != nil {
		t.Fatalf("run D: resume failed: %v", errD)
	}
	// D must continue from where C stopped, not start at the top. Offset 0 is the
	// newest message, so a restart would show up as first_request_offset=0.
	if firstOffsetD == 0 {
		t.Fatalf("run D: resumed at the top (offset=0) instead of below the cursor C left at offset=%d", curC.offset)
	}
	if firstOffsetD != curC.offset {
		t.Fatalf("run D: first request offset=%d, want the cursor C left, offset=%d", firstOffsetD, curC.offset)
	}
	// The cursor is the durable record of how far C got, so the cursor - not the
	// number of pages it fetched - says how many rows C committed. A page fetched
	// but not committed leaves the cursor where it was, and D then has to scan
	// that page itself; counting fetched pages would hide exactly that gap.
	if curC.offset <= 1 || curC.offset > measureTotal {
		t.Fatalf("run C: cursor offset %d is not a resume point inside the channel (1..%d]", curC.offset, measureTotal)
	}
	committedC := measureTotal - (curC.offset - 1)
	if scannedD != curC.offset-1 {
		t.Fatalf("run D: scanned %d rows, want exactly the %d rows below the cursor C left at offset %d",
			scannedD, curC.offset-1, curC.offset)
	}
	if got := committedC + scannedD; got != measureTotal {
		t.Fatalf("run D: C committed %d rows (cursor left at offset %d) and D scanned %d, %d in total, want %d",
			committedC, curC.offset, scannedD, got, measureTotal)
	}
	// D starts at the bottom of the history below the cursor, so its first
	// request carries min=0 rather than a bounded window.
	if firstMinD != 0 {
		t.Fatalf("run D: first request min=%d, want 0 - the resume walks to the oldest message", firstMinD)
	}
	stateD, _ := stC.ScanStateOf(measurePeer)
	rawD, presentD := stC.GetKV(scanCursorKey(measurePeer))
	if stateD.WatermarkID != measureTotal {
		t.Fatalf("run D: watermark is %d after a complete scan, want %d", stateD.WatermarkID, measureTotal)
	}
	if !stateD.Complete {
		t.Fatalf("run D: the scan did not record itself complete")
	}
	// A cleared cursor is stored as an empty value rather than a deleted key, so
	// the value is what says it is cleared; presentD is reported in the log.
	if rawD != "" {
		t.Fatalf("run D: the cursor survived a complete scan (raw=%q)", rawD)
	}
	if mC.HasScanCheckpoint(measurePeer) {
		t.Fatalf("run D: a checkpoint survived a complete scan")
	}
	// The arithmetic above says the two halves add up; this says what actually
	// landed in the store. Every id in the channel is present exactly once.
	stored, errIDs := storedMessageIDs(stC, measurePeer)
	if errIDs != nil {
		t.Fatalf("read the stored messages: %v", errIDs)
	}
	if len(stored) != measureTotal {
		t.Fatalf("the store holds %d messages for the channel, want %d", len(stored), measureTotal)
	}
	seen := make(map[int]bool, len(stored))
	for _, id := range stored {
		if seen[id] {
			t.Fatalf("message %d was stored twice", id)
		}
		seen[id] = true
	}
	for id := 1; id <= measureTotal; id++ {
		if !seen[id] {
			t.Fatalf("message %d is missing from the store after a complete scan", id)
		}
	}
	t.Logf("D store distinct_ids=%d want=%d lowest=%d highest=%d duplicates=0 missing=0",
		len(stored), measureTotal, stored[len(stored)-1], stored[0])
	t.Logf("D resume first_request_offset=%d first_request_min=%d (cursor_after_C=%d) pages=%d scanned=%d elapsed=%.3fs",
		firstOffsetD, firstMinD, curC.offset, pagesD, scannedD, elapsedD.Seconds())
	t.Logf("D totals scanned_C_plus_D=%d want=%d (C committed %d rows below cursor offset %d from %d fetched pages, D rows %d) watermark=%d complete=%v cursor_raw=%q cursor_present=%v checkpoint=%v",
		committedC+scannedD, measureTotal, committedC, curC.offset, pagesC, scannedD, stateD.WatermarkID, stateD.Complete, rawD, presentD, mC.HasScanCheckpoint(measurePeer))

	// ---- Budget answer, and the largest channel that fits.
	fitMessages := int(measureBudget/perPage) * scanPageSize
	t.Logf("BUDGET measured=%.1fs budget=%.0fs fits=%v headroom=%.1fs largest_channel_that_fits=%d messages (%d pages) dominant_cost=%s",
		elapsedA.Seconds(), measureBudget.Seconds(), elapsedA < measureBudget,
		measureBudget.Seconds()-elapsedA.Seconds(), fitMessages, int(measureBudget/perPage), dominant(paceSum, rowSum, fetchSum))
	// An extrapolation from the measured per-page cost, not a measurement: a
	// channel large enough to hit the budget outright. It assumes the cost stays
	// linear in page count, which it does while pacing is the dominant share
	// (93.9% of B), since pacing is one fixed gap per page.
	t.Logf("EXTRAPOLATION budget_hit_at=%d messages (%d pages) from per_page=%dms x %d rows per page; assumption=linear in pages because %s dominates",
		fitMessages, int(measureBudget/perPage), perPage.Milliseconds(), scanPageSize, dominant(paceSum, rowSum, fetchSum))
}

func dominant(pace, rows, fetch time.Duration) string {
	best := "pacing"
	top := pace
	if rows > top {
		best, top = "store rows", rows
	}
	if fetch > top {
		best = "network (stubbed)"
	}
	return best
}

// storedMessageIDs reads every message id the store holds for one chat, walking
// the pages the way the app does.
func storedMessageIDs(st *store.Store, peerKey string) ([]int, error) {
	var ids []int
	before := 0
	for {
		page, err := st.Messages(peerKey, before, 200)
		if err != nil {
			return nil, err
		}
		if len(page) == 0 {
			break
		}
		for _, m := range page {
			ids = append(ids, m.MsgID)
		}
		before = page[0].MsgID
	}
	return ids, nil
}
