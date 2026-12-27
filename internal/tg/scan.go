package tg

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/catalog"
	"uno/internal/store"
)

// scanPageSize is how many messages one history read asks for. Telegram's own
// clients use 100; a bigger page is a bigger flood risk for no real gain.
const scanPageSize = 100

// defaultScanPace is the gap between history pages. Telegram's own clients do
// not fire history reads back to back, and neither does this one.
const defaultScanPace = 250 * time.Millisecond

// scanPace is the gap this manager waits between pages. A Manager built by New
// leaves it zero and gets defaultScanPace; a test sets its own manager's gap so
// it measures the work rather than the waiting, without touching anything the
// other tests share.
func (m *Manager) scanPace() time.Duration {
	if m.pace <= 0 {
		return defaultScanPace
	}
	return m.pace
}

// ErrVaultScanRetired reports that the account connection which admitted the scan changed.
var ErrVaultScanRetired = errors.New("The account connection changed during this Vault scan. Start a new scan when signed in.")

// ErrVaultScanBusy reports that this channel already has a scan in progress.
var ErrVaultScanBusy = errors.New("This channel is already scanning. Wait for it to finish and try again.")

type vaultScanRegistry struct {
	mu    sync.Mutex
	peers map[string]struct{}
}

func (s *vaultScanRegistry) begin(peer string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, busy := s.peers[peer]; busy {
		return false
	}
	if s.peers == nil {
		s.peers = make(map[string]struct{})
	}
	s.peers[peer] = struct{}{}
	return true
}

func (s *vaultScanRegistry) end(peer string) {
	s.mu.Lock()
	delete(s.peers, peer)
	s.mu.Unlock()
}

type vaultScanScope struct {
	epoch uint64
	self  *Self
	state State
}

func (m *Manager) vaultScope() vaultScanScope {
	m.mu.Lock()
	defer m.mu.Unlock()
	return vaultScanScope{m.vaultScanEpoch, m.self, m.state}
}

func (m *Manager) vaultScopeCurrent(scope vaultScanScope) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.vaultScanEpoch == scope.epoch && m.self == scope.self && m.state == scope.state && m.logoutCleanup == 0
}

// A retired operation cannot enter the store after the sign-out wipe. An
// already admitted short store operation finishes before the wipe starts.
// Do not hold the manager mutex across SQLite or Telegram calls.
func (m *Manager) vaultScanCommit(scope vaultScanScope, write func() error) error {
	m.vaultScanCommitBarrier.RLock()
	defer m.vaultScanCommitBarrier.RUnlock()
	if !m.vaultScopeCurrent(scope) {
		return ErrVaultScanRetired
	}
	return write()
}

type vaultHistoryFetch func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error)

// ScanChannel reads a channel from its watermark and records what the captions
// say, then moves the watermark.
//
// The watermark is what makes a big channel usable: a 20,000-message channel is
// read once, and opening it again asks only for what is newer.
//
// Two records move at different times, and the difference is the point.
//
// The watermark is written once, by store.FinishVaultScan, and only when the
// loop has read the channel back to its beginning. It records the highest id the
// scan sequence saw, marks the channel complete, and adds the rows the finishing
// run parsed to the channel's running total - parsed rows, not items indexed,
// which also counts what an earlier interrupted run found.
//
// A scan that stops on its deadline or an error never calls it: no watermark
// moves and no completed-run rows are counted. That is not the same as throwing
// the work away. Every Vault item the scan parsed is already stored, page by
// page, and stays stored; what waits is the claim that the channel is read, and
// the next scan carries the interrupted run's progress forward (below).
//
// The resume cursor is the record that moves while a scan runs: after every page
// the loop rewrites vault-scan-cursor:<peer> with offset:minID:newest, which is
// the page it stopped on and the highest id it has seen. The next scan starts
// from that offset and takes its newest into the watermark it eventually writes,
// so a run that was cut short is finished by the next one rather than repeated.
// A crash or a deadline therefore repeats at most the page it was on.
//
// A finished scan clears the cursor in the same write that moves the watermark,
// so a crash between the two cannot leave a cursor under a watermark that has
// already moved past it.
func (m *Manager) ScanChannel(ctx context.Context, peerKey string, progress func(scanned int)) (int, error) {
	return m.scanChannel(ctx, peerKey, m.vaultHistoryFetcher, progress)
}

// ScanChannelWithStatus binds the response metadata to the account epoch
// that admitted the scan, even if it returned a deadline just before sign-out.
func (m *Manager) ScanChannelWithStatus(ctx context.Context, peerKey string, progress func(scanned int)) (scanned int, state store.ScanState, resumeAvailable bool, scanErr, statusErr error) {
	scope := m.vaultScope()
	scanned, scanErr = m.scanChannelScoped(ctx, peerKey, m.vaultHistoryFetcher, progress, scope)
	if errors.Is(scanErr, ErrVaultScanRetired) {
		return
	}
	state, resumeAvailable, statusErr = m.vaultScanStatus(peerKey, scope)
	return
}

func (m *Manager) scanChannel(ctx context.Context, peerKey string, prepare func(string) (vaultHistoryFetch, error), progress func(scanned int)) (int, error) {
	return m.scanChannelScoped(ctx, peerKey, prepare, progress, m.vaultScope())
}

func (m *Manager) scanChannelScoped(ctx context.Context, peerKey string, prepare func(string) (vaultHistoryFetch, error), progress func(scanned int), scope vaultScanScope) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if scope.state != StateReady || scope.self == nil || scope.self.ID == 0 || !m.vaultScopeCurrent(scope) {
		return 0, ErrVaultScanRetired
	}
	// Take the slot before reading the watermark, and keep it until the scan
	// has committed the new watermark or returned without advancing it.
	if !m.vaultScans.begin(peerKey) {
		return 0, ErrVaultScanBusy
	}
	defer m.vaultScans.end(peerKey)

	state, err := m.st.ScanStateOf(peerKey)
	if !m.vaultScopeCurrent(scope) {
		return 0, ErrVaultScanRetired
	}
	if err != nil {
		return 0, err
	}
	fetch, err := prepare(peerKey)
	if !m.vaultScopeCurrent(scope) {
		return 0, ErrVaultScanRetired
	}
	if err != nil {
		return 0, err
	}
	return m.scanPagesScoped(ctx, peerKey, state.WatermarkID, fetch, progress, scope)
}

func (m *Manager) vaultHistoryFetcher(peerKey string) (vaultHistoryFetch, error) {
	client := m.connectedClient()
	if client == nil {
		return nil, fmt.Errorf("not connected to Telegram")
	}
	ip, err := m.inputPeer(peerKey)
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context, offsetID, minID int) ([]tg.MessageClass, error) {
		res, err := client.API().MessagesGetHistory(ctx, &tg.MessagesGetHistoryRequest{
			Peer:     ip,
			OffsetID: offsetID,
			Limit:    scanPageSize,
			MinID:    minID,
		})
		if err != nil {
			return nil, err
		}
		return vaultHistoryRows(res)
	}, nil
}

// scanPages walks a channel one page at a time, pacing itself and waiting out a
// throttle instead of failing.
//
// This is the path that gets an account throttled if it is wrong: a 20,000
// message channel is two hundred requests, and firing them back to back is how
// a client earns a FLOOD_WAIT. So it sends one request at a time, pauses between
// pages, and on a throttle it waits on the shared gate and retries the same
// page rather than throwing the scan away. The gate's not-before time is kept in
// the store by the caller, so a restart does not start hammering again.
func (m *Manager) scanPages(ctx context.Context, peerKey string, watermark int, fetch func(context.Context, int, int) ([]tg.MessageClass, error), progress func(scanned int)) (int, error) {
	return m.scanPagesScoped(ctx, peerKey, watermark, fetch, progress, m.vaultScope())
}

func (m *Manager) scanPagesScoped(ctx context.Context, peerKey string, watermark int, fetch vaultHistoryFetch, progress func(scanned int), scope vaultScanScope) (int, error) {
	if !m.vaultScopeCurrent(scope) {
		return 0, ErrVaultScanRetired
	}
	minID := watermark
	offsetID := 0
	newest := watermark
	scanned := 0
	// A scan that ran out of budget leaves the page it stopped at behind, so the
	// next one starts there instead of at the newest message. Without this the
	// work of every attempt is thrown away and a channel big enough to outlast
	// the budget can never be read: it starts again from the top, every time.
	if resumed, ok := m.resumeCursor(peerKey); ok && resumed.minID == watermark {
		offsetID, minID = resumed.offset, resumed.minID
		// The watermark this scan writes has to say what the whole sequence of
		// attempts read, not just what this one read. A resumed attempt starts
		// below everything the earlier one parsed, so a watermark grown only
		// from this attempt's rows would sit under them and every later scan
		// would re-read them.
		if resumed.newest > newest {
			newest = resumed.newest
		}
	}

	// Subtitles recorded for this channel before this scan. A message observed
	// now with no file at all has lost whatever it carried, and a subtitle row
	// left behind would keep an episode listed as subtitled that no longer is.
	knownSubtitles := map[int]bool{}
	if subs, err := m.st.VaultSubtitles(peerKey); err == nil {
		for _, sub := range subs {
			knownSubtitles[sub.MsgID] = true
		}
	}

	for {
		select {
		case <-ctx.Done():
			return scanned, ctx.Err()
		default:
		}

		if !m.gate.Wait(func() bool { return ctx.Err() != nil || !m.vaultScopeCurrent(scope) }) {
			if !m.vaultScopeCurrent(scope) {
				return scanned, ErrVaultScanRetired
			}
			return scanned, ctx.Err()
		}

		if !m.vaultScopeCurrent(scope) {
			return scanned, ErrVaultScanRetired
		}
		rows, err := fetch(ctx, offsetID, minID)
		if !m.vaultScopeCurrent(scope) {
			return scanned, ErrVaultScanRetired
		}
		if err != nil {
			if wait, isFlood := tgerr.AsFloodWait(err); isFlood {
				if err := m.vaultScanCommit(scope, func() error {
					m.gate.Note(wait, "scan flood wait")
					until, _ := m.gate.Until()
					_ = m.st.PutKV(floodKey, strconv.FormatInt(until.Unix(), 10))
					return nil
				}); err != nil {
					return scanned, err
				}
				// Same page, after the pause. Losing the scan here would mean
				// starting the whole channel again.
				continue
			}
			return scanned, err
		}
		if len(rows) == 0 {
			break
		}
		lastID := 0
		for _, row := range rows {
			id, msg := vaultHistoryEntry(row, peerKey)
			if id <= minID || (offsetID > 0 && id >= offsetID) {
				continue
			}
			if id > newest {
				newest = id
			}
			if lastID == 0 || id < lastID {
				lastID = id
			}
			if msg == nil {
				continue // service and empty rows advance pagination only
			}
			name, size, fileID, hasFile := messageFile(msg)
			if !hasFile {
				// The message is here and it carries nothing: whatever was
				// recorded for it is gone from the channel. Only a row that is
				// actually there is touched, so a scan of a long channel does not
				// write once per message.
				if knownSubtitles[id] {
					delete(knownSubtitles, id)
					if err := m.vaultScanCommit(scope, func() error { return m.st.DeleteVaultSubtitle(peerKey, id) }); err != nil {
						return scanned, err
					}
				}
				continue
			}
			// A subtitle is its own message beside the episode, not a quality of
			// the video: it is parsed the same way and recorded against the
			// episode it names, so the Vault can say which episodes carry one.
			if language, isSubtitle := subtitleFile(name); isSubtitle {
				parsed := catalog.Parse(msg.Message, subtitleEpisodeName(name))
				if key := catalog.SeriesKey(parsed.Title); key != "" && parsed.Episode > 0 {
					sub := store.VaultSubtitle{
						PeerKey: peerKey, MsgID: id, SeriesKey: key, Title: parsed.Title,
						Season: parsed.Season, Episode: parsed.Episode, EpisodeEnd: parsed.EpisodeEnd,
						Language: language, Name: name, Size: size, FileID: fileID,
					}
					if err := m.vaultScanCommit(scope, func() error { return m.st.PutVaultSubtitle(sub) }); err != nil {
						return scanned, err
					}
					knownSubtitles[id] = true
				}
				continue
			}
			item, ok := catalog.Parse(msg.Message, name).VaultItemWithFile(peerKey, id, size, msg.Message, fileID)
			if !ok {
				continue
			}
			// Keep the parser's source key. Similar spellings are not verified
			// production identities; confirmed grouping belongs in the separate
			// exact-document overlay, never in the scanner's source writes.
			if err := m.vaultScanCommit(scope, func() error { return m.st.PutVaultItem(item) }); err != nil {
				return scanned, err
			}
			// The same message can be re-posted or re-indexed as a video after
			// it was read as a subtitle; the row that made it a subtitle is
			// stale then, and would claim the episode still has one.
			if err := m.vaultScanCommit(scope, func() error { return m.st.DeleteVaultSubtitle(peerKey, id) }); err != nil {
				return scanned, err
			}
			scanned++
		}
		if lastID <= 0 {
			// A repeated or malformed response is not proof that the scan
			// reached the end. Leave the watermark where it was.
			return scanned, fmt.Errorf("Telegram did not return an older Vault history page; try again")
		}
		if progress != nil {
			if err := m.vaultScanCommit(scope, func() error { progress(scanned); return nil }); err != nil {
				return scanned, err
			}
		}
		// The limit caps the number of rows, not the history. An advancing
		// short page can have older eligible rows after it. Stop here only
		// when there can be no integer ID strictly between the two bounds.
		// The page is committed with the cursor that points past it, so a scan
		// that dies here resumes at the next page rather than at the top.
		if err := m.vaultScanCommit(scope, func() error { return m.saveResumeCursor(peerKey, lastID, minID, newest) }); err != nil {
			return scanned, err
		}
		if lastID-minID == 1 {
			break
		}
		offsetID = lastID

		// One request at a time, with a gap. The gap is small because the gate
		// does the real work when Telegram complains, but it keeps a big channel
		// from arriving as a burst.
		select {
		case <-ctx.Done():
			return scanned, ctx.Err()
		case <-time.After(m.scanPace()):
		}
	}

	// The channel has been read to its beginning, so there is nothing to resume.
	// The watermark and the clear are one commit: a cursor left behind by a
	// crash between them would start the next scan at a floor the committed
	// watermark has moved past.
	if err := m.vaultScanCommit(scope, func() error { return m.st.FinishVaultScan(peerKey, newest, scanned, scanCursorKey(peerKey)) }); err != nil {
		return scanned, err
	}
	return scanned, nil
}

// HasScanCheckpoint reports whether this channel has a durable place to resume
// from. It is what makes a scan that ran out of budget a pause rather than a
// failure: the work is saved, so there is something to continue.
func (m *Manager) HasScanCheckpoint(peerKey string) bool {
	_, available, err := m.VaultScanStatus(peerKey)
	return err == nil && available
}

// VaultScanStatus exposes only a validated local checkpoint flag, never its
// raw cursor. The read must not cross a manager retirement or logout wipe.
func (m *Manager) VaultScanStatus(peerKey string) (store.ScanState, bool, error) {
	return m.vaultScanStatus(peerKey, m.vaultScope())
}

// VaultCatalogue binds the series and resume metadata to the same account
// epoch. A potentially larger read does not hold the short commit barrier;
// instead, discard its result if the connection retires before status is read.
func (m *Manager) VaultCatalogue(peerKey string) ([]store.VaultSeries, store.ScanState, bool, error) {
	scope := m.vaultScope()
	if !m.vaultScopeCurrent(scope) {
		return nil, store.ScanState{}, false, ErrVaultScanRetired
	}
	series, err := m.st.VaultSeriesOf(peerKey)
	if !m.vaultScopeCurrent(scope) {
		return nil, store.ScanState{}, false, ErrVaultScanRetired
	}
	if err != nil {
		return nil, store.ScanState{}, false, err
	}
	state, available, err := m.vaultScanStatus(peerKey, scope)
	if err != nil {
		return nil, store.ScanState{}, false, err
	}
	return series, state, available, nil
}

func (m *Manager) vaultScanStatus(peerKey string, scope vaultScanScope) (store.ScanState, bool, error) {
	var state store.ScanState
	var raw string
	err := m.vaultScanCommit(scope, func() error {
		var err error
		state, raw, err = m.st.ScanStateAndCursor(peerKey, scanCursorKey(peerKey))
		return err
	})
	if err != nil {
		return store.ScanState{}, false, err
	}
	if !m.vaultScopeCurrent(scope) {
		return store.ScanState{}, false, ErrVaultScanRetired
	}
	cursor, valid := parseScanCursor(raw)
	return state, valid && cursor.minID == state.WatermarkID, nil
}

// scanCursor is where an unfinished scan stopped: the id to continue below, the
// floor it was walking to, and the highest id the sequence of attempts has read.
// A cursor whose floor is not the committed watermark is stale - a scan finished
// after it was written - and is ignored rather than resumed.
// The last of those is what keeps the finished scan's watermark honest, so a
// channel read across two attempts is not re-read on every scan after it.
type scanCursor struct {
	offset int
	minID  int
	newest int
}

func scanCursorKey(peerKey string) string { return "vault-scan-cursor:" + peerKey }

func (m *Manager) resumeCursor(peerKey string) (scanCursor, bool) {
	raw, ok := m.st.GetKV(scanCursorKey(peerKey))
	if !ok {
		return scanCursor{}, false
	}
	return parseScanCursor(raw)
}

func parseScanCursor(raw string) (scanCursor, bool) {
	parts := strings.Split(raw, ":")
	if len(parts) != 3 {
		return scanCursor{}, false
	}
	o, err1 := strconv.Atoi(parts[0])
	n, err2 := strconv.Atoi(parts[1])
	top, err3 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || err3 != nil ||
		n < 0 || o <= n || top < o || top > math.MaxInt32 {
		return scanCursor{}, false
	}
	return scanCursor{offset: o, minID: n, newest: top}, true
}

func (m *Manager) saveResumeCursor(peerKey string, offset, minID, newest int) error {
	raw := strconv.Itoa(offset) + ":" + strconv.Itoa(minID) + ":" + strconv.Itoa(newest)
	return m.st.PutKV(scanCursorKey(peerKey), raw)
}

// vaultHistoryRows preserves the raw page slots: service or empty entries
// count toward Telegram's limit even though the Vault cannot catalogue them.
func vaultHistoryRows(res tg.MessagesMessagesClass) ([]tg.MessageClass, error) {
	if res == nil {
		return nil, fmt.Errorf("Telegram did not return a Vault history page; try again")
	}
	modified, ok := res.AsModified()
	if !ok || modified == nil {
		return nil, fmt.Errorf("Telegram did not return a Vault history page; try again")
	}
	return modified.GetMessages(), nil
}

func vaultHistoryEntry(row tg.MessageClass, peerKey string) (int, *tg.Message) {
	switch msg := row.(type) {
	case *tg.Message:
		if msg != nil && vaultHistoryPeer(msg.PeerID, peerKey) {
			return msg.ID, msg
		}
	case *tg.MessageService:
		if msg != nil && vaultHistoryPeer(msg.PeerID, peerKey) {
			return msg.ID, nil
		}
	case *tg.MessageEmpty:
		// A peerless placeholder belongs to this exact history request,
		// but only for advancing the cursor, never for indexing media.
		if msg != nil && (msg.PeerID == nil || vaultHistoryPeer(msg.PeerID, peerKey)) {
			return msg.ID, nil
		}
	}
	return 0, nil
}

func vaultHistoryPeer(peer tg.PeerClass, want string) bool {
	switch p := peer.(type) {
	case *tg.PeerUser:
		if p == nil {
			return false
		}
	case *tg.PeerChat:
		if p == nil {
			return false
		}
	case *tg.PeerChannel:
		if p == nil {
			return false
		}
	}
	key, ok := PeerKey(peer)
	return ok && key == want
}

// messageFile pulls the file name and size out of a message's document, which
// is what the parser needs beside the caption.
func messageFile(msg *tg.Message) (name string, size int64, fileID int64, ok bool) {
	if msg == nil || msg.Media == nil {
		return "", 0, 0, false
	}
	media, isDoc := msg.Media.(*tg.MessageMediaDocument)
	if !isDoc {
		return "", 0, 0, false
	}
	doc, isFile := media.Document.(*tg.Document)
	if !isFile {
		return "", 0, 0, false
	}
	for _, attr := range doc.Attributes {
		if fn, isName := attr.(*tg.DocumentAttributeFilename); isName {
			name = fn.FileName
		}
	}
	return name, doc.Size, doc.ID, true
}
