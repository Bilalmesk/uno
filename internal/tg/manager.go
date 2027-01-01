// Package tg wraps gotd/td: one long-lived MTProto client per process, a login
// state machine the HTTP layer can drive step by step, and a cache in front of
// every read so the UI never waits on the network for something it already has.
package tg

import (
	"context"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gotd/td/telegram"
	"github.com/gotd/td/telegram/auth"
	"github.com/gotd/td/telegram/dcs"
	"github.com/gotd/td/telegram/downloader"
	"github.com/gotd/td/telegram/updates"
	"github.com/gotd/td/tg"
	"github.com/gotd/td/tgerr"

	"uno/internal/config"
	"uno/internal/diag"
	"uno/internal/download"
	"uno/internal/secret"
	"uno/internal/store"
)

// State is where the login flow currently stands.
type State string

// Login states.
const (
	StateUnconfigured State = "unconfigured"
	StateConnecting   State = "connecting"
	StateNeedPhone    State = "need_phone"
	StateNeedCode     State = "need_code"
	StateNeedPassword State = "need_password"
	StateNeedSignup   State = "need_signup"
	StateReady        State = "ready"
	StateError        State = "error"
)

// Self is the signed-in account as the UI shows it.
type Self struct {
	ID        int64  `json:"id"`
	FirstName string `json:"first_name"`
	LastName  string `json:"last_name"`
	Username  string `json:"username"`
	Phone     string `json:"phone"`
	PhotoID   int64  `json:"photo_id"`
	// Premium is the account's own Telegram Premium flag, read from the same
	// user record as the rest of this struct. It gates custom emoji reactions:
	// the page needs it to know which pills it may offer, and SendReaction
	// re-reads it at call time because a subscription lapses.
	Premium bool `json:"premium"`
}

// Status is the whole login state, served at /api/state.
type Status struct {
	ProxyRepair bool   `json:"proxy_repair,omitempty"`
	State       State  `json:"state"`
	Error       string `json:"error,omitempty"`
	// What this build can do, as a set rather than a field per feature: video
	// calls will want the same seam. Voice means the send path can take a voice
	// note; the microphone itself belongs to the page, which still refuses to
	// draw a mic without a recorder.
	Caps map[string]bool `json:"caps,omitempty"`
	// Which build this is for calling. Every build that ships says hold; only a
	// build made with -tags calls_on says calls_on. It is in the status so the
	// page and a person can see it, and in the binary so a release can be proved
	// by looking for it rather than by trusting the command line.
	CallsBuild string `json:"calls_build"`
	Self       *Self  `json:"self,omitempty"`
	HasAPIID   bool   `json:"has_api_id"`
	Configured bool   `json:"configured"`
	DeviceName string `json:"device_name"`
	// A sign-out could not finish removing local data.
	LogoutCleanupPending bool `json:"logout_cleanup_pending,omitempty"`
	// The saved sign-in may remain available on disk until cleanup succeeds.
	LogoutSessionCleanupPending bool `json:"logout_session_cleanup_pending,omitempty"`
	// Telegram was never told about the local sign-out,
	// because the core had no connection. The session may still be listed on
	// the account.
	SignOutUnconfirmed bool `json:"sign_out_unconfirmed,omitempty"`
	// ProtectedAtRest reports whether the API hash and the session are
	// encrypted with the platform's user-bound key store.
	ProtectedAtRest bool `json:"protected_at_rest"`
	// CodeChannel is where Telegram said it sent the login code: "app",
	// "sms", "word", "phrase", "call", "flash", "missed" or "unknown".
	CodeChannel   string `json:"code_channel,omitempty"`
	CodeBeginning string `json:"code_beginning,omitempty"`
	// CodeLength is how many digits Telegram said the code has, when it says.
	CodeLength int   `json:"code_length,omitempty"`
	ResendAt   int64 `json:"resend_at,omitempty"` // Unix milliseconds, shared by call and resend.
	// CanCall reports whether Telegram offered a phone call as the next way to
	// deliver the code.
	CanCall bool `json:"can_call,omitempty"`
	// PasswordHint is the hint the account owner set for the two-step password.
	PasswordHint string `json:"password_hint,omitempty"`
	Phone        string `json:"phone,omitempty"`
	// LastSyncAt and LastSyncError say when the chat list was last pulled and
	// what went wrong if it was not.
	LastSyncAt      int64  `json:"last_sync_at,omitempty"`
	LastSyncError   string `json:"last_sync_error,omitempty"`
	SkippedEntities int    `json:"skipped_entities,omitempty"`
}

// Event is one push to connected UIs.
type Event struct {
	Type  string `json:"type"`
	Data  any    `json:"data"`
	Scope string `json:"-"`
}

// Hub fan-outs events to every connected UI.
type Hub struct {
	mu   sync.Mutex
	subs map[int]chan Event
	next int
}

// NewHub creates an empty hub.
func NewHub() *Hub { return &Hub{subs: map[int]chan Event{}} }

// Subscribe registers a listener and returns a cancel function.
func (h *Hub) Subscribe() (<-chan Event, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	id := h.next
	h.next++
	ch := make(chan Event, 64)
	h.subs[id] = ch
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if c, ok := h.subs[id]; ok {
			delete(h.subs, id)
			close(c)
		}
	}
}

// Publish sends an event to every listener, dropping it for slow ones.
func (h *Hub) Publish(ev Event) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, ch := range h.subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

// Manager owns the MTProto client and the login state machine.
type Manager struct {
	mediaUse         sync.RWMutex
	mediaAdded       atomic.Int64
	mediaTrimStarted atomic.Bool
	mediaTrimming    atomic.Bool
	support          diag.ProfileSupport
	callSupport      diag.CallSupport

	// streams holds the media being fetched while they are watched, so a second
	// request for the same video joins the fetch already running instead of
	// starting a second one.
	streamMu sync.Mutex
	streams  map[string]*MediaStream
	// paused holds what a closed player left of one media, so the next play of
	// it does not start from zero. Same lock and key as streams.
	paused map[string]pausedMedia

	mu    sync.Mutex
	cfg   config.Config
	dir   string
	st    *store.Store
	hub   *Hub
	state State
	err   string
	self  *Self

	outgoing    *outgoingCall       // guarded by mu
	channelJoin *channelJoinSession // guarded by mu
	joinReview  *joinRequestReview  // guarded by mu
	banReview   *memberBanReview    // guarded by mu
	adminReview *adminEditReview    // guarded by mu

	// pinSource answers "which message does this chat pin now" for the tests
	// that drive a pin update without a signed-in session. Nil in a real run,
	// where the chat itself is asked.
	pinSource  pinSource
	pinLookups map[string]*int // active requests only, guarded by mu
	// pinGates serializes the banner writes for one chat, so two authoritative
	// pin writes for the same chat land in the order they arrived without the
	// store's busy timeout landing on every other caller. Guarded by mu.
	pinGates map[string]*pinGate
	pinEpoch uint64 // invalidates even queued offline pin commits on stop; guarded by mu
	// A sign-out wipe or profile close waits for pin commits already in the
	// store. No general manager mutex is held during this drain.
	pinCommitBarrier sync.RWMutex

	// Vault scans outlive individual Telegram callbacks. Scope every index,
	// checkpoint and completion write to the account/run that admitted it.
	vaultScanEpoch         uint64 // guarded by mu
	vaultScanCommitBarrier sync.RWMutex

	// Positive profile member-count hints are session-bound local writes.
	// Logout drains admitted writes before clearing the underlying rows.
	peerProfileCountCommitBarrier sync.RWMutex

	// Story shelf: the active list and opaque Telegram state live in memory for
	// one account, never in the cache. The two mutexes keep one list fetch and
	// one view receipt at a time without serializing unrelated requests.
	storiesMu      sync.Mutex
	storiesFetchMu sync.Mutex
	storiesViewMu  sync.Mutex
	storySource    storiesSource

	credentialsMu sync.Mutex // serialize setup/restart with sign-out and its local cleanup
	// One chat-list walk at a time, and no queue: a walk holds the slot across
	// the shared flood gate and the gap between pages, which can be minutes on a
	// large account, and a refresh that waited for it held an IPC slot the whole
	// time. Eight of those were the whole pool, and every other request was
	// answered "busy" - which from the window is a hang. A refresh that cannot
	// have the slot answers from the cache instead. See beginDialogSync.
	dialogSyncOnce  sync.Once
	dialogSyncSlot  chan struct{}
	credentialsRoot string // account set root; empty for local-only setup
	resolver        dcs.Resolver
	// identityInUse is the client string the live connection opened with.
	identityInUse ClientIdentity
	logoutCleanup logoutCleanupTasks // guarded by mu; intentionally tied to this running profile
	uploadWait    uploadWaitState    // guarded by mu; only for the client Telegram throttled

	// emojiMu guards emoji, which holds custom emoji documents resolved by
	// document id. emojiFlight serialises the requests, so two renders asking
	// for the same ids issue one call rather than two.
	emojiMu     sync.Mutex
	emojiFlight sync.Mutex
	emoji       map[int64]MediaInfo

	// stickerMu guards the three sticker maps. stickers holds the documents
	// of every pack listed this session, keyed by document id; stickerSet
	// remembers which pack a document came from, so an expired file reference
	// can be refreshed by listing that pack again; stickerPacks holds the
	// access hash of each installed pack, so the page can name one by id.
	stickerMu    sync.Mutex
	stickers     map[int64]MediaInfo
	stickerSet   map[int64]int64
	stickerPacks map[int64]int64
	// stickerSeq numbers the pack listings in the order they were admitted,
	// and stickerApplied is the newest one whose answer has been written. An
	// answer that comes back after a newer list has already been written is
	// stale: writing it would put back a pack that newer list dropped.
	stickerSeq     uint64
	stickerApplied uint64
	// stickerGenSeq numbers the eligibility changes, and stickerGen holds the
	// number a pack last moved at. A detail answer carries the number its pack
	// had when the request was made, so an answer that was held while the pack
	// was retired - or retired and installed again - cannot write afterwards.
	stickerGenSeq uint64
	stickerGen    map[int64]uint64
	// stickerDetailSeq numbers the pack-document requests in the order they
	// were admitted, and stickerDetailApplied holds the newest one written per
	// pack. Two details for one pack can be in flight at once, and the older
	// answer must not replace the documents the newer one wrote.
	stickerDetailSeq     uint64
	stickerDetailApplied map[int64]uint64

	// synthMu guards synth, which maps a random id to the local message
	// standing in for it until Telegram's copy arrives.
	synthMu sync.Mutex
	synth   map[int64]standIn
	// earlyIDs is reserved only for active local sends, before their RPC.
	// Guarded by synthMu; released on every RPC outcome. Zero means no ID,
	// and -1 means contradictory early IDs. Unrelated updates are ignored.
	earlyIDs  map[int64]int
	botStarts botAttempts

	phone           string
	codeHash        string
	codeChannel     string
	codeBeginning   string
	codeLength      int
	resendAt        time.Time
	canCall         bool
	passwordHint    string
	lastSyncAt      int64
	lastSyncErr     string
	skippedEntities int
	folderSync      sync.Mutex
	folderRefresh   *telegram.Client

	// gate is the one pause shared by every request that talks to Telegram for
	// bulk data: downloads and channel scans. Telegram throttles per method on
	// the client, so sleeping in one place while another keeps sending just
	// extends the throttle.
	gate download.Gate

	vaultScans vaultScanRegistry // one scan per peer in this account

	// pace is the gap this manager waits between bulk history pages. Zero means
	// defaultScanPace; a test sets it on its own manager to measure the work
	// without the deliberate waiting.
	pace time.Duration

	// One public directory query at a time. A new search cancels the one in
	// flight, and publicSearchGen is what stops a cancelled older call from
	// clearing the cancel of the search that replaced it.
	publicSearchMu     sync.Mutex
	publicSearchCancel context.CancelFunc
	publicSearchGen    int

	// The same one-query-at-a-time gate for the search that asks Telegram for
	// messages across the account's chats. It is separate from the directory's
	// because the two are different scopes with different rate limits, and a
	// person typing in one should not cancel an answer in the other.
	everywhereMu     sync.Mutex
	everywhereCancel context.CancelFunc
	everywhereGen    int

	updaterMu     sync.Mutex
	updater       updateApplier
	updaterCancel context.CancelFunc
	newUpdater    func() updateApplier
	reloadForGap  func(context.Context) error
	// gaps is the current connection's queue of update gaps. The reload button
	// needs it: a channel gap still queued is one a reader can ask for now
	// instead of waiting for the next pass.
	gaps *gapRecovery
	// channelRecoveryMu serializes the channel refetches themselves, taken inside
	// recoverChannelGap so both callers pass through it: the gap worker and a
	// reload the reader asked for. One lock for every channel, coarse on purpose.
	channelRecoveryMu  sync.Mutex
	client             *telegram.Client
	sessionsConnection *sessionConnection
	inlineButtonKey    [32]byte
	dispatcher         *tg.UpdateDispatcher
	cancel             context.CancelFunc
	runContext         context.Context
	runDone            chan struct{}
	connected          chan struct{}
	connectOnce        sync.Once
	sessionIO          sync.Mutex
	sessionPath        string
	legacySessionPath  string
	verifyAccount      func(int64) error
	// downloadMedia is the downloader MediaFile uses. It is a field so a test
	// can drive the thumbnail path, including its recovery from an expired
	// file reference, without a Telegram client. nil means the connected
	// client's own downloader.
	downloadMedia func(tg.InputFileLocationClass) (*downloader.Builder, error)

	// testHookStream holds the windows a test needs to retire a fetch between
	// the moment it is found and the moment it is used, which is where a
	// check-then-act would hand a player a stream that is already gone. It is a
	// field rather than a package variable so one manager's test cannot hold
	// another manager's window. Nil in production, and every call site is one
	// nil check.
	testHookStream func(stage string, s *MediaStream)
	// refreshVideoPreview renews an expired video still from its source. A test
	// sets it for the same reason as downloadMedia.
	refreshVideoPreview func(context.Context, store.Message, MediaInfo) (MediaInfo, error)
	// gapHistoryPageFn drives the channel gap refetch in a test without a
	// connection. Nil means the real history page.
	gapHistoryPageFn func(context.Context, string, int, int) (MessagePage, error)
	// catchUpDialogs and catchUpHistory are the two network phases of the gap
	// catch-up: the chat list, then one chat's newest page. They are fields so
	// a test can drive the case that matters most here - the chat list coming
	// back while the history behind it does not - without a Telegram client.
	// The outcome the pass reports and the notice the reader gets stay real.
	catchUpDialogs     func(context.Context) error
	catchUpHistory     func(context.Context, string, int, int) ([]store.Message, error)
	profileVerified    atomic.Bool
	signOutUnconfirmed atomic.Bool
	background         sync.WaitGroup
}

// New builds a manager. Call Start to connect.
func New(dir string, cfg config.Config, st *store.Store, hub *Hub) *Manager {
	return NewWithResolver(dir, cfg, st, hub, nil)
}

// NewWithResolver allows the caller to select the Telegram transport resolver.
// A nil resolver keeps the default network behavior.
func NewWithResolver(dir string, cfg config.Config, st *store.Store, hub *Hub, resolver dcs.Resolver) *Manager {
	d := tg.NewUpdateDispatcher()
	m := &Manager{
		cfg:               cfg,
		dir:               dir,
		st:                st,
		hub:               hub,
		resolver:          resolver,
		state:             StateUnconfigured,
		dispatcher:        &d,
		connected:         make(chan struct{}),
		runDone:           make(chan struct{}),
		sessionPath:       filepath.Join(dir, "session.bin"),
		legacySessionPath: filepath.Join(dir, "session.json"),
	}
	m.reloadForGap = m.syncAndCatchUp
	return m
}

// SetAccountStorage configures an isolated profile before Start. The verifier
// runs before any newly authenticated Telegram identity is allowed to use
// this profile's existing cache.
func (m *Manager) SetAccountStorage(path, legacy string, verify func(int64) error) {
	m.sessionPath, m.legacySessionPath, m.verifyAccount = path, legacy, verify
}

// SetSharedCredentialRoot selects desktop credential storage before Start.
// Telegram sessions still use the separate per-profile paths set above.
func (m *Manager) SetSharedCredentialRoot(root string) {
	m.credentialsRoot = root
}

// Status returns the current login state.
// Caps says what this build can do, as a set rather than a field per feature:
// video calls will want the same seam. Voice means the send path can take a voice
// note, which it can because a voice note goes out as an audio file. The page
// still needs a recorder of its own before it draws a microphone.
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.statusLocked()
}

func (m *Manager) statusLocked() Status {
	var resendAt int64
	var beginning string
	if m.state == StateNeedCode {
		beginning = m.codeBeginning
	}
	if m.state == StateNeedCode && !m.resendAt.IsZero() {
		resendAt = m.resendAt.UnixMilli()
	}
	return Status{
		ResendAt:      resendAt,
		CodeBeginning: beginning,
		State:         m.state,
		Error:         m.err,
		ProxyRepair:   m.state == StateError && m.err == ErrProxyUnavailable.Error(),
		Self:          m.self,
		HasAPIID:      m.cfg.APIID != 0 && m.cfg.APIHash != "",
		Configured:    m.cfg.APIID != 0 && m.cfg.APIHash != "",
		DeviceName:    m.cfg.DeviceName,
		// Voice is on: the destination is bound before the microphone opens, a
		// note recorded in one chat is never posted into another, and a failed
		// start releases the device. What that leaves unproven is Telegram's own
		// side of an audio upload, which only a real account can show - so the
		// first one is best sent in Saved Messages.
		Caps:                        map[string]bool{"voice": true, "outgoing_calls": m.outgoingCallsAvailableLocked()},
		CallsBuild:                  outgoingCallsBuild,
		ProtectedAtRest:             secret.Protected(),
		LogoutCleanupPending:        m.state == StateNeedPhone && m.logoutCleanup != 0,
		LogoutSessionCleanupPending: m.state == StateNeedPhone && m.logoutCleanup&wipeLogoutSession != 0,
		SignOutUnconfirmed:          m.signOutUnconfirmed.Load(),
		CodeChannel:                 m.codeChannel,
		CodeLength:                  m.codeLength,
		CanCall:                     m.canCall,
		PasswordHint:                m.passwordHint,
		Phone:                       m.phone,
		LastSyncAt:                  m.lastSyncAt,
		LastSyncError:               m.lastSyncErr,
		SkippedEntities:             m.skippedEntities,
	}
}

// SetCredentials stores the developer API id and hash, then reconnects.
func (m *Manager) SetCredentials(id int, hash string) error {
	if id <= 0 || hash == "" {
		return errors.New("api_id and api_hash are both required")
	}
	m.credentialsMu.Lock()
	defer m.credentialsMu.Unlock()

	m.mu.Lock()
	cfg := m.cfg
	m.mu.Unlock()
	samePair := cfg.APIID == id && cfg.APIHash == hash
	cfg.APIID, cfg.APIHash = id, hash
	if m.credentialsRoot != "" {
		if err := config.SetShared(m.credentialsRoot, id, hash); err != nil {
			if errors.Is(err, config.ErrDifferentSharedCredentials) {
				return config.ErrDifferentSharedCredentials
			}
			return errors.New("Could not save the shared Telegram API credentials. Try again.")
		}
		if samePair {
			return nil // Do not restart an already configured account.
		}
	} else if err := cfg.Save(m.dir); err != nil {
		return fmt.Errorf("save config: %w", err)
	}

	// A failed protected-storage write must not mark the manager configured.
	m.Stop()
	m.mu.Lock()
	m.cfg = cfg
	m.mu.Unlock()
	m.Start()
	return nil
}

func (m *Manager) setState(s State, errMsg string) {
	m.mu.Lock()
	// Late Telegram callbacks from the retiring run cannot restore login or
	// discard a retry before that run finishes and its saved key is removed.
	if s != StateNeedPhone && m.runContext != nil && m.logoutCleanup&wipeLogoutSession != 0 {
		m.mu.Unlock()
		return
	}
	prev := m.state
	m.state = s
	if prev == StateNeedCode && s != StateNeedCode {
		m.codeBeginning = ""
	}
	if s != StateReady && m.outgoing != nil {
		m.outgoing.stop()
	}
	m.err = errMsg
	if s != StateNeedPhone {
		m.logoutCleanup = 0 // Never carry the old cleanup authority into a new login.
	}
	status := Status{
		State: s, Error: errMsg, Self: m.self,
		ProxyRepair:                 s == StateError && errMsg == ErrProxyUnavailable.Error(),
		HasAPIID:                    m.cfg.APIID != 0 && m.cfg.APIHash != "",
		Configured:                  m.cfg.APIID != 0 && m.cfg.APIHash != "",
		DeviceName:                  m.cfg.DeviceName,
		Caps:                        map[string]bool{"voice": true, "outgoing_calls": m.outgoingCallsAvailableLocked()},
		CallsBuild:                  outgoingCallsBuild,
		LogoutCleanupPending:        m.logoutCleanup != 0,
		LogoutSessionCleanupPending: m.logoutCleanup&wipeLogoutSession != 0,
		SignOutUnconfirmed:          m.signOutUnconfirmed.Load(),
	}
	m.mu.Unlock()
	if prev != s {
		// A read that lands while the connection is not ready is refused
		// outright, and the page can only say it failed. Without the
		// transitions there is no way to tell how often that happened, or
		// whether it followed a drop, a throttle or a sign-out.
		what := string(prev) + " -> " + string(s)
		// The UI retains its existing status error; the diagnostic only
		// records whether a reason was present, never its raw contents.
		log.Printf("uno: telegram state %s has_reason=%t", what, errMsg != "")
	}
	m.hub.Publish(Event{Type: "state", Data: status})
}

// Start connects, or reports that credentials are still missing.
func (m *Manager) Start() {
	m.mu.Lock()
	if m.cancel != nil || m.logoutCleanup&wipeLogoutSession != 0 {
		m.mu.Unlock()
		return
	}
	cfg := m.cfg
	if cfg.APIID == 0 || cfg.APIHash == "" {
		m.mu.Unlock()
		m.setState(StateUnconfigured, "")
		return
	}
	// The per-run channels belong to this run. Reusing the process-wide ones
	// meant a second Start closed an already closed channel and panicked, and
	// left waitConnected answering from a connection that had already ended.
	connected := make(chan struct{})
	runDone := make(chan struct{})
	m.connected = connected
	m.runDone = runDone
	ctx, cancel := context.WithCancel(context.Background())
	m.cancel = cancel
	m.runContext = ctx
	m.mu.Unlock()

	// A message written by an earlier run, before Telegram gave it an id, cannot
	// be matched to Telegram's copy once the process that wrote it is gone. It
	// goes now, so the chat does not show it twice and the reader is not left
	// with a message nothing can delete.
	m.purgeStandIns()

	// The any-chat handlers, not the private-chat ones: a channel message, an
	// edit in a supergroup and a read receipt from either all arrive through
	// the channel updates, and registering only the private handlers is why
	// groups and channels never updated live.
	m.dispatcher.OnMessageID(m.onMessageID)
	m.dispatcher.OnAnyNewMessage(m.onAnyNewMessage)
	m.dispatcher.OnAnyEditMessage(m.onAnyEditMessage)
	m.dispatcher.OnWebPage(func(ctx context.Context, e tg.Entities, update *tg.UpdateWebPage) error {
		return m.onWebPage(ctx, e, update)
	})
	m.dispatcher.OnAnyDeleteMessages(m.onAnyDeleteMessages)
	m.dispatcher.OnAnyReadOutbox(m.onAnyReadOutbox)
	m.dispatcher.OnAnyTyping(m.onAnyTyping)
	m.dispatcher.OnChannelMessageViews(m.onChannelMessageViews)
	m.dispatcher.OnUserStatus(m.onUserStatus)
	m.dispatcher.OnUser(m.onUserInfo)
	m.dispatcher.OnPhoneCall(m.onPhoneCall)
	m.dispatcher.OnPhoneCallSignalingData(m.onCallSignal)
	m.folderUpdateHandlers()
	m.bindPinnedMessages()
	m.bindStories()

	m.profileVerified.Store(false)
	sessionsConn := newSessionConnection()
	sessionsChanges := make(chan struct{}, 1)
	// A stored proxy that cannot be used stops the connection instead of being
	// ignored. A person who asked for a proxy must not be routed around it
	// because the saved config went bad, so the reason is shown and nothing is
	// dialled.
	resolver, err := m.resolverFor()
	if err != nil {
		cancel()
		m.mu.Lock()
		m.cancel = nil
		m.mu.Unlock()
		// The first clause says which thing to fix. On its own the proxy's own
		// words read like a login failure, and a person who set a proxy wrongly
		// should not have to guess that the app is fine and the setting is not.
		// The offline repair pane is keyed to this sanitized state in both
		// Status and the state event. Do not turn it into a generic error.
		if errors.Is(err, ErrProxyUnavailable) {
			m.setState(StateError, ErrProxyUnavailable.Error())
		} else {
			reason := strings.TrimPrefix(err.Error(), "that proxy is not valid: ")
			m.setState(StateError, "Uno could not connect: the proxy is set but unusable. "+reason)
		}
		return
	}
	// What this connection opens with, recorded so the page can tell a choice
	// that is in force from one that is waiting for the next connect.
	identity := m.ClientIdentity()
	m.mu.Lock()
	m.identityInUse = identity
	m.mu.Unlock()
	client := telegram.NewClient(cfg.APIID, cfg.APIHash, telegram.Options{
		Resolver:       resolver,
		SessionStorage: m.sessionStorage(ctx),
		UpdateHandler:  telegram.UpdateHandlerFunc(m.handleRawUpdates),
		Logger:         gotdLogger{},
		Device: deviceConfig(telegram.DeviceConfig{
			DeviceModel:    cfg.DeviceName,
			SystemVersion:  "desktop",
			AppVersion:     "0.1.82",
			LangCode:       "en",
			SystemLangCode: "en",
		}, identity),
		OnConnectionState: func(state telegram.ConnectionState) {
			sessionsConn.update(state)
			select {
			case sessionsChanges <- struct{}{}:
			default:
			}
		},
		OnSelfError: func(ctx context.Context, err error) error { return nil },
		OnAuthLost: func(ctx context.Context, err error) error {
			m.profileVerified.Store(false)
			m.setState(StateNeedPhone, "session ended from another device")
			return nil
		},
	})
	m.mu.Lock()
	m.client = client
	m.sessionsConnection = sessionsConn
	m.inlineButtonKey = newInlineButtonKey()
	m.mu.Unlock()

	m.setState(StateConnecting, "")
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-runDone:
				return
			case <-sessionsChanges:
				if m.hub != nil && ctx.Err() == nil {
					m.hub.Publish(Event{Type: "sessions_connection"})
				}
			}
		}
	}()
	go func() {
		defer close(runDone)
		// A crash in this goroutine would take the whole core down and leave the
		// window waiting on a process that is gone, so it is contained.
		defer func() {
			if r := recover(); r != nil {
				log.Printf("uno: panic in the Telegram loop: %v", r)
				m.setState(StateError, "Uno hit an internal error talking to Telegram, restart it")
			}
		}()
		var once sync.Once
		err := client.Run(ctx, func(ctx context.Context) error {
			once.Do(func() { close(connected) })
			m.afterConnect(ctx)
			<-ctx.Done()
			return nil
		})
		if err != nil && ctx.Err() == nil {
			m.setState(StateError, err.Error())
		}
	}()
}

// afterConnect runs on every (re)connect.
func (m *Manager) afterConnect(ctx context.Context) {
	st, err := m.client.Auth().Status(ctx)
	if err != nil {
		m.setState(StateError, err.Error())
		return
	}
	if !st.Authorized || st.User == nil {
		m.mu.Lock()
		prev := m.state
		m.mu.Unlock()
		if prev != StateNeedCode && prev != StateNeedPassword {
			m.setState(StateNeedPhone, "")
		}
		return
	}
	if err := m.setSelf(st.User); err != nil {
		m.setState(StateError, err.Error())
		return
	}
	m.setState(StateReady, "")

	// The update loop belongs to this connection and runs on this connection's
	// context: it ends when the connection ends, and the next connection starts
	// a new one. A single loop started once would exit on the first drop and
	// never come back, which would silently stop live updates.
	if m.self != nil {
		if api := m.client.API(); api != nil {
			m.startUpdater(ctx, api, m.self.ID)
		}
	}

	m.applyGhostOnline(ctx)
	m.background.Add(1)
	go func() {
		defer m.background.Done()
		defer func() {
			if r := recover(); r != nil {
				log.Printf("uno: panic while loading chats: %v", r)
				m.hub.Publish(Event{Type: "notice", Data: map[string]string{
					"text": "Uno hit an internal error loading your chats. Press Retry.",
				}})
			}
		}()
		sctx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		// A refresh that found a walk already running is not a failure: that
		// walk publishes what it finds, and announcing "could not refresh" for
		// it would put an error in front of a list that is about to arrive.
		if err := m.SyncDialogs(sctx); err != nil && !errors.Is(err, ErrDialogSyncBusy) {
			m.hub.Publish(Event{Type: "notice", Data: map[string]string{"text": "Could not refresh chats: " + err.Error()}})
		}
		if err := m.catchUp(sctx); err != nil && sctx.Err() == nil {
			// The chat list is on screen already, and opening a chat re-fetches
			// its history, so a catch-up that left history behind is logged
			// here rather than announced: the reader can act on the list, and
			// the history arrives when they open the chat.
			diag.LogError("uno: catch-up after connect", err)
		}
	}()
}

// updateApplier is the part of gotd's updates.Manager Uno uses: it takes the
// raw updates and, while running, replays what was missed.
type updateApplier interface {
	Handle(ctx context.Context, u tg.UpdatesClass) error
	Run(ctx context.Context, api updates.API, userID int64, opt updates.AuthOptions) error
}

// handleRawUpdates is the one door every update comes through. It keeps the
// account check that a half-verified connection needs, and then hands the
// update to the state manager, which is what knows whether it is the next one
// in sequence, a duplicate, or the far side of a gap. With no manager running,
// which is the moment between a drop and the next connection, updates still go
// to the dispatcher: a live message must never be dropped because the catch-up
// loop is between connections.
func (m *Manager) handleRawUpdates(ctx context.Context, update tg.UpdatesClass) error {
	// Login updates arrive before profile verification. Forward only a wakeup,
	// never the update itself, and keep the cache guard below in force.
	if containsLoginUpdate(update) {
		m.mu.Lock()
		awaiting := m.state == StateNeedPhone && m.self == nil
		m.mu.Unlock()
		if awaiting {
			m.hub.Publish(Event{Type: "qr_refresh", Data: struct{}{}})
		}
	}
	if m.verifyAccount != nil && !m.profileVerified.Load() {
		return nil // An as-yet unverified connection must not write this cache.
	}
	m.updaterMu.Lock()
	up := m.updater
	m.updaterMu.Unlock()
	if up == nil {
		return m.dispatcher.Handle(ctx, update)
	}
	return up.Handle(ctx, update)
}

// newUpdateManager builds the state manager: one pts per message box, the
// difference loop when a gap appears, and differenceTooLong handled as its own
// state. The numbers live in the store, so a restart resumes instead of
// starting over.
func (m *Manager) newUpdateManager(ctx context.Context, gaps *gapRecovery) updateApplier {
	request := func(reason gapReason) {
		if ctx.Err() == nil {
			gaps.request(reason)
		}
	}
	return updates.New(updates.Config{
		Handler: m.dispatcher,
		Storage: kvUpdatesState{st: m.st},
		Logger:  gotdLogger{},
		OnTooLong: func() {
			request(gapGlobal)
		},
		OnLoadUserStateFailed: func() {
			// A first run has no state and nothing to miss, so it must stay
			// quiet. A store that already holds chats and has lost its update
			// state is a returning user who may have missed something.
			if ctx.Err() != nil {
				return
			}
			if dialogs, err := m.st.Dialogs(); err == nil && len(dialogs) > 0 {
				request(gapMissingState)
			}
		},
		OnChannelGap: func(gap updates.ChannelGap) {
			// The payload is the whole point: which channel, the pts range it
			// lost and the top message to page back from. A bit alone left the
			// recovery to a chat-list walk that cannot reach a channel gap.
			gaps.requestChannel(gap)
		},
	})
}

// startUpdater runs the update loop for one connection. Each connection gets
// its own manager and its own goroutine, so a drop ends one loop and the next
// connection starts another; the fallback in handleRawUpdates covers the
// moment in between.
func (m *Manager) startUpdater(ctx context.Context, api updates.API, userID int64) {
	upCtx, cancel := context.WithCancel(ctx)
	gaps := newGapRecovery()
	var up updateApplier
	if factory := m.newUpdater; factory != nil {
		up = factory()
	} else {
		up = m.newUpdateManager(upCtx, gaps)
	}
	m.mu.Lock()
	reload := m.reloadForGap
	m.mu.Unlock()
	if reload != nil {
		// The chat list and the per-channel refetches are separate phases with
		// separate failures. They run one after the other, on the same report,
		// so a pass that finished one and not the other can say which.
		inner := reload
		reload = func(ctx context.Context) error {
			rep := &gapPassReport{channels: true}
			switch err := inner(ctx); {
			case err == nil:
				rep.dialogs, rep.history = true, true
			default:
				var prev *gapPassReport
				if errors.As(err, &prev) {
					rep = prev
				} else {
					rep.err = err
					return rep
				}
			}
			// Channel gaps are recovered whether or not the chat list landed:
			// they are per channel, and a failed walk says nothing about them.
			if pending := gaps.channelSnapshot(); len(pending) > 0 {
				m.recoverChannelGaps(ctx, gaps, pending, rep)
			}
			if rep.err != nil || !rep.channels {
				return rep
			}
			return nil
		}
	}
	m.updaterMu.Lock()
	if m.updaterCancel != nil {
		m.updaterCancel()
	}
	m.updater = up
	m.updaterCancel = cancel
	m.gaps = gaps
	m.updaterMu.Unlock()
	m.background.Add(1)
	go func() {
		defer m.background.Done()
		defer func() {
			if r := recover(); r != nil {
				log.Printf("uno: panic in update catch-up: %v", r)
			}
		}()
		var recoveryDone chan struct{}
		defer func() {
			cancel()
			// This connection's loop is over; stop routing through it before
			// waiting for its canceled fallback to finish.
			m.updaterMu.Lock()
			if m.updater == up {
				m.updater = nil
				m.updaterCancel = nil
				m.gaps = nil
			}
			m.updaterMu.Unlock()
			if recoveryDone != nil {
				<-recoveryDone
			}
		}()
		if reload != nil {
			recoveryDone = make(chan struct{})
			go func() {
				defer close(recoveryDone)
				gaps.run(upCtx, reload, func(reasons gapReason, outcome string) {
					m.updaterMu.Lock()
					defer m.updaterMu.Unlock()
					if m.updater != up || upCtx.Err() != nil ||
						(m.verifyAccount != nil && !m.profileVerified.Load()) {
						return
					}
					log.Printf("uno: update gap fallback: reason=%s outcome=%s", reasons, outcome)
					// A refresh that worked closed the gaps that made it
					// necessary, and the chat list is current afterwards, so
					// there is nothing to tell the reader. One that could not
					// finish is worth a line, and gapNotice says which half
					// finished.
					if outcome == "refreshed" {
						log.Printf("uno: chat list refreshed after a gap (%s); nothing is reported to the reader", reasons)
					} else {
						m.hub.Publish(gapNotice(reasons, outcome))
					}
				})
			}()
		}
		if err := up.Run(upCtx, api, userID, updates.AuthOptions{}); err != nil && upCtx.Err() == nil {
			diag.LogError("uno: update catch-up stopped", err)
		}
	}()
}

// What a gap pass tells the reader, by outcome. A refreshed chat list with
// unfinished history is not the same news as a refresh that failed, and the
// reader can only act on the difference if it is stated.
const (
	gapNoticeFailedText  = "Uno couldn’t refresh your chat list."
	gapNoticePartialText = "Uno refreshed your chat list, but some older messages may not be there."
)

// gapNotice describes what the reload actually reached. A dialog-list refresh
// on its own is not a proven catch-up of every message, so a pass that
// refreshed the list and left history behind says so instead of borrowing
// either the failure line or silence.
func gapNotice(reasons gapReason, outcome string) Event {
	// About the chat list, not about replayed updates: which updates were
	// replayed is the client's bookkeeping, and a reader cannot act on it.
	text := gapNoticeFailedText
	if outcome == "partial" {
		text = gapNoticePartialText
	}
	return Event{Type: "notice", Data: map[string]string{
		"kind":    "catch-up-fallback",
		"reason":  reasons.String(),
		"outcome": outcome,
		"text":    text,
	}}
}

// syncAndCatchUp is the reload itself: the chat list, then the recent history
// of the chats it knows. It is a resync, not a replay, which is why the user is
// told the gap was not replayed.
//
// The two phases report separately, because they fail separately: a chat list
// that came back says nothing about the history behind it. An error from the
// chat list is a failed refresh; errCatchUpPartial means the list is current
// and the history is not.
func (m *Manager) syncAndCatchUp(ctx context.Context) error {
	if m.verifyAccount != nil && !m.profileVerified.Load() {
		return context.Canceled
	}
	// The report carries each phase's result out of here, because the caller has
	// to tell the reader which half finished. A chat list that came back is not
	// undone by history that did not, and neither is undone by the pass running
	// out of time after they landed.
	rep := &gapPassReport{channels: true}
	// A chat-list walk that is already running is not a failed refresh: it is
	// the same list being refreshed, and it publishes what it finds. Treating it
	// as a failure is how a connection gap that landed while a walk was running
	// put "Uno couldn't refresh your chat list" in front of a reader whose list
	// was on its way - the same line the sync endpoint stopped saying.
	if err := m.refreshForCatchUp(ctx); err != nil && !errors.Is(err, ErrDialogSyncBusy) {
		rep.err = err
		return rep
	}
	rep.dialogs = true
	if err := m.catchUp(ctx); err != nil {
		rep.err = err
		return rep
	}
	rep.history = true
	return nil
}

// refreshForCatchUp is the chat-list phase of the gap catch-up.
func (m *Manager) refreshForCatchUp(ctx context.Context) error {
	if m.catchUpDialogs != nil {
		return m.catchUpDialogs(ctx)
	}
	return m.refreshDialogs(ctx, false)
}

// historyForCatchUp is one chat's history phase of the gap catch-up.
func (m *Manager) historyForCatchUp(ctx context.Context, peerKey string, before, limit int) ([]store.Message, error) {
	if m.catchUpHistory != nil {
		return m.catchUpHistory(ctx, peerKey, before, limit)
	}
	return m.History(ctx, peerKey, before, limit)
}

func (m *Manager) handleProfileUpdate(ctx context.Context, update tg.UpdatesClass) error {
	if m.verifyAccount != nil && !m.profileVerified.Load() {
		return nil // An as-yet unverified connection must not write this cache.
	}
	return m.dispatcher.Handle(ctx, update)
}

func (m *Manager) setSelf(u *tg.User) error {
	if u == nil || u.ID == 0 {
		return errors.New("Telegram did not identify the signed-in account")
	}
	if u.Deleted {
		return errors.New("The signed-in Telegram account was deleted.")
	}
	if m.verifyAccount != nil {
		if err := m.verifyAccount(u.ID); err != nil {
			m.profileVerified.Store(false)
			return err
		}
	}
	self := &Self{
		ID:        u.ID,
		FirstName: u.FirstName,
		LastName:  u.LastName,
		Username:  u.Username,
		Phone:     u.Phone,
		Premium:   u.Premium,
	}
	if p, ok := u.Photo.AsNotEmpty(); ok {
		self.PhotoID = p.PhotoID
	}
	m.mu.Lock()
	if m.logoutCleanup&wipeLogoutSession != 0 {
		m.mu.Unlock()
		return context.Canceled
	}
	m.profileVerified.Store(true)
	m.self = self
	m.joinReview = nil
	m.banReview = nil
	m.adminReview = nil
	m.mu.Unlock()
	if peer, ok := peerFromUser(u); ok {
		_ = m.st.UpsertPeer(peer)
	}
	return nil
}

// Stop closes the client connection. It is safe to call twice, and a Start
// after it gets a fresh run rather than the remains of the last one.
func (m *Manager) Stop() {
	m.stop(false)
}

// StopForAccount drains all Telegram work before its profile database can
// close. The desktop router has already canceled and joined the IPC routes,
// media reads and download queue, so nothing else can start a job here.
func (m *Manager) StopForAccount() {
	m.stop(true)
	m.pinCommitBarrier.Lock()
	m.pinCommitBarrier.Unlock()
	m.vaultScanCommitBarrier.Lock()
	m.vaultScanCommitBarrier.Unlock()
}

func (m *Manager) stop(wait bool) bool {
	m.profileVerified.Store(false)
	m.mu.Lock()
	m.pinEpoch++
	m.vaultScanEpoch++
	m.pinLookups = nil
	m.joinReview = nil
	m.banReview = nil
	m.adminReview = nil
	cancel := m.cancel
	done := m.runDone
	m.mu.Unlock()
	if cancel != nil {
		cancel()
		if wait {
			<-done
		} else {
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				log.Printf("uno: the Telegram loop did not stop within five seconds")
				return false // Don't nil a client that still has a live callback.
			}
		}
	}
	if wait {
		m.background.Wait()
	}
	m.mu.Lock()
	stopped := m.runDone == done
	if stopped {
		m.cancel = nil
		m.client = nil
		m.sessionsConnection = nil
		m.runContext = nil
	}
	m.mu.Unlock()
	return stopped
}

// waitConnected waits for the connection, but never forever: a handler that
// blocks takes the whole interface with it, because there is one loop behind
// every request. A bounded wait turns "the app is stuck" into a sentence.
func (m *Manager) waitConnected(ctx context.Context) error {
	m.mu.Lock()
	ch := m.connected
	m.mu.Unlock()
	if ch == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
	}
	select {
	case <-ch:
		return nil
	case <-ctx.Done():
		return errors.New("Telegram is taking too long to answer; the app is still trying in the background")
	}
}

// SendCode asks Telegram to send a login code to phone.
func (m *Manager) SendCode(ctx context.Context, phone string) error {
	if !m.credentialsMu.TryLock() {
		return errors.New("another sign-in request is in progress")
	}
	defer m.credentialsMu.Unlock()
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	if phone == "" {
		return errors.New("phone number is required")
	}
	if err := m.waitConnected(ctx); err != nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	sent, err := m.client.Auth().SendCode(ctx, phone, auth.SendCodeOptions{})
	if err != nil {
		return humanError(err)
	}
	switch v := sent.(type) {
	case *tg.AuthSentCode:
		m.rememberCode(phone, v, time.Now())
		m.setState(StateNeedCode, "")
		return nil
	case *tg.AuthSentCodeSuccess:
		if authz, ok := v.Authorization.(*tg.AuthAuthorization); ok {
			return m.finishLogin(ctx, authz)
		}
		return errors.New("Telegram did not identify the signed-in account")
	default:
		return fmt.Errorf("unexpected code response: %T", sent)
	}
}

// SignIn submits the login code.
func (m *Manager) SignIn(ctx context.Context, code string) error {
	if !m.credentialsMu.TryLock() {
		return errors.New("another sign-in request is in progress")
	}
	defer m.credentialsMu.Unlock()
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	m.mu.Lock()
	phone, hash := m.phone, m.codeHash
	beginning := m.codeBeginning
	m.mu.Unlock()
	if phone == "" || hash == "" {
		return errors.New("request a login code first")
	}
	if !matchesCodeBeginning(code, beginning) {
		return errors.New("check the beginning of the login word or phrase")
	}
	if err := m.waitConnected(ctx); err != nil {
		return err
	}
	authz, err := m.client.Auth().SignIn(ctx, phone, code, hash)
	if err != nil {
		if isPasswordNeeded(err) {
			m.setState(StateNeedPassword, "")
			m.loadPasswordHint(ctx)
			return nil
		}
		if errors.Is(err, &auth.SignUpRequired{}) {
			// No account exists for this number: that is a sign-up, not an error.
			m.setState(StateNeedSignup, "")
			return nil
		}
		return humanError(err)
	}
	return m.finishLogin(ctx, authz)
}

func matchesCodeBeginning(code, beginning string) bool {
	return beginning == "" || strings.HasPrefix(strings.ToLower(strings.TrimSpace(code)), strings.ToLower(beginning))
}

// Keep the deadline with the current challenge. Reloading the page must
// neither restart the timeout nor permit an earlier resend.
func (m *Manager) rememberCode(phone string, sent *tg.AuthSentCode, now time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.phone, m.codeHash = phone, sent.PhoneCodeHash
	m.codeChannel, m.codeLength, m.canCall = describeSentCode(sent)
	m.codeBeginning = ""
	switch kind := sent.Type.(type) {
	case *tg.AuthSentCodeTypeSMSWord:
		m.codeBeginning, _ = kind.GetBeginning()
	case *tg.AuthSentCodeTypeSMSPhrase:
		m.codeBeginning, _ = kind.GetBeginning()
	}
	m.resendAt = time.Time{}
	if seconds, ok := sent.GetTimeout(); ok && seconds > 0 {
		m.resendAt = now.Add(time.Duration(seconds) * time.Second)
	}
}

// describeSentCode says where the code went and whether a call is on offer.
func describeSentCode(sent *tg.AuthSentCode) (channel string, length int, canCall bool) {
	switch v := sent.Type.(type) {
	case *tg.AuthSentCodeTypeApp:
		channel, length = "app", v.Length
	case *tg.AuthSentCodeTypeSMS:
		channel, length = "sms", v.Length
	case *tg.AuthSentCodeTypeSMSWord:
		channel = "word"
	case *tg.AuthSentCodeTypeSMSPhrase:
		channel = "phrase"
	case *tg.AuthSentCodeTypeCall:
		channel, length = "call", v.Length
	case *tg.AuthSentCodeTypeFlashCall:
		channel = "flash"
	case *tg.AuthSentCodeTypeMissedCall:
		channel = "missed"
	default:
		channel = "unknown"
	}
	if next, ok := sent.GetNextType(); ok && next != nil {
		if _, isCall := next.(*tg.AuthCodeTypeCall); isCall {
			canCall = true
		}
	}
	return channel, length, canCall
}

// ResendCode asks Telegram to send the login code again. Which channel it uses
// is Telegram's choice; the result updates what the screen says.
func (m *Manager) ResendCode(ctx context.Context) error {
	if !m.credentialsMu.TryLock() {
		return errors.New("another sign-in request is in progress")
	}
	defer m.credentialsMu.Unlock()
	return m.resendCode(ctx)
}

func (m *Manager) resendCode(ctx context.Context) error {
	m.mu.Lock()
	phone, hash := m.phone, m.codeHash
	pending := m.state == StateNeedCode && phone != "" && hash != ""
	wait := time.Now().Before(m.resendAt)
	m.mu.Unlock()
	if !pending {
		return errors.New("request a login code first")
	}
	if wait {
		return errors.New("wait before requesting another login code")
	}
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	if err := m.waitConnected(ctx); err != nil {
		return err
	}
	sent, err := m.client.Auth().ResendCode(ctx, phone, hash)
	if err != nil {
		return humanError(err)
	}
	switch v := sent.(type) {
	case *tg.AuthSentCode:
		m.rememberCode(phone, v, time.Now())
		m.setState(StateNeedCode, "")
		return nil
	case *tg.AuthSentCodeSuccess:
		if authz, ok := v.Authorization.(*tg.AuthAuthorization); ok {
			return m.finishLogin(ctx, authz)
		}
	}
	return errors.New("unexpected login code response")
}

// RequestCallCode asks for the code by phone call. Telegram only offers that
// when it said a call was the next option, so the screen only shows it then.
func (m *Manager) RequestCallCode(ctx context.Context) error {
	if !m.credentialsMu.TryLock() {
		return errors.New("another sign-in request is in progress")
	}
	defer m.credentialsMu.Unlock()
	m.mu.Lock()
	canCall := m.canCall
	m.mu.Unlock()
	if !canCall {
		return errors.New("Telegram has not offered a phone call for this login")
	}
	return m.resendCode(ctx)
}

// loadPasswordHint fetches the hint the account owner set for the two-step
// password, so the screen can show it instead of an empty box.
func (m *Manager) loadPasswordHint(ctx context.Context) {
	if m.client == nil {
		return
	}
	pwd, err := m.client.API().AccountGetPassword(ctx)
	if err != nil {
		return
	}
	m.mu.Lock()
	m.passwordHint = pwd.Hint
	m.mu.Unlock()
}

// SignUp creates the account for a number Telegram said has none.
func (m *Manager) SignUp(ctx context.Context, firstName, lastName string) error {
	if !m.credentialsMu.TryLock() {
		return errors.New("another sign-in request is in progress")
	}
	defer m.credentialsMu.Unlock()
	if m.client == nil {
		return errors.New("not connected to Telegram yet, try again in a moment")
	}
	m.mu.Lock()
	phone, hash := m.phone, m.codeHash
	m.mu.Unlock()
	if phone == "" || hash == "" {
		return errors.New("start again with your phone number")
	}
	if strings.TrimSpace(firstName) == "" {
		return errors.New("enter your first name")
	}
	authz, err := m.client.Auth().SignUp(ctx, auth.SignUp{
		PhoneNumber:   phone,
		PhoneCodeHash: hash,
		FirstName:     strings.TrimSpace(firstName),
		LastName:      strings.TrimSpace(lastName),
	})
	if err != nil {
		if isPasswordNeeded(err) {
			m.setState(StateNeedPassword, "")
			m.loadPasswordHint(ctx)
			return nil
		}
		return humanError(err)
	}
	return m.finishLogin(ctx, authz)
}

// LeavePasswordStep forgets the pending login locally. Never log out, reset
// the account, send another code or change the Telegram password here.
func (m *Manager) LeavePasswordStep() (Status, bool) {
	if !m.credentialsMu.TryLock() {
		return Status{}, false
	}
	defer m.credentialsMu.Unlock()
	m.mu.Lock()
	if m.state != StateNeedPassword || m.self != nil || m.logoutCleanup != 0 || m.runContext == nil || m.runContext.Err() != nil {
		m.mu.Unlock()
		return Status{}, false
	}
	m.phone, m.codeHash, m.codeChannel, m.passwordHint = "", "", "", ""
	m.codeLength, m.canCall = 0, false
	m.codeBeginning = ""
	m.resendAt = time.Time{}
	m.state, m.err = StateNeedPhone, ""
	status := m.statusLocked()
	m.mu.Unlock()
	m.hub.Publish(Event{Type: "state", Data: status})
	return status, true
}

// SubmitPassword completes a two-factor login.
func (m *Manager) SubmitPassword(ctx context.Context, password string) error {
	if password == "" {
		return errors.New("enter your two-step password")
	}
	if !m.credentialsMu.TryLock() {
		return errors.New("another sign-in request is in progress")
	}
	defer m.credentialsMu.Unlock()
	m.mu.Lock()
	client, run := m.client, m.runContext
	m.mu.Unlock()
	current := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return client != nil && run != nil && run.Err() == nil && m.client == client &&
			m.runContext == run && m.state == StateNeedPassword && m.self == nil && m.logoutCleanup == 0
	}
	if !current() {
		return errors.New("the password request expired, start sign-in again")
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stop := context.AfterFunc(run, cancel)
	defer stop()
	if err := m.waitConnected(ctx); err != nil {
		return err
	}
	authz, err := checkLoginPassword(ctx, current, func() (*tg.AuthAuthorization, error) {
		return client.Auth().Password(ctx, password)
	})
	if err != nil {
		return err
	}
	return m.finishLogin(ctx, authz)
}

// gotd obtains a new challenge on every Password invocation. Only an
// explicitly spent challenge warrants another invocation for this submit.
func checkLoginPassword(ctx context.Context, current func() bool, check func() (*tg.AuthAuthorization, error)) (*tg.AuthAuthorization, error) {
	expired := errors.New("the password request expired, start sign-in again")
	if ctx.Err() != nil || !current() {
		return nil, expired
	}
	result, err := check()
	if tgerr.Is(err, "SRP_ID_INVALID") && ctx.Err() == nil && current() {
		result, err = check()
	}
	if ctx.Err() != nil || !current() {
		return nil, expired
	}
	if err != nil {
		return nil, humanError(err)
	}
	if result == nil {
		return nil, expired
	}
	return result, nil
}

func (m *Manager) finishLogin(ctx context.Context, authz *tg.AuthAuthorization) error {
	u, _ := authz.User.(*tg.User)
	if err := m.setSelf(u); err != nil {
		m.setState(StateError, err.Error())
		return err
	}
	m.support.Clear() // A new authorization must not reuse the old session report.
	m.callSupport.Clear()
	m.setState(StateReady, "")
	m.applyGhostOnline(ctx)
	m.mu.Lock()
	run := m.runContext
	m.mu.Unlock()
	if run == nil {
		return nil
	}
	m.background.Add(1)
	go func() {
		defer m.background.Done()
		defer func() {
			if r := recover(); r != nil {
				log.Printf("uno: panic while loading chats: %v", r)
			}
		}()
		sctx, cancel := context.WithTimeout(run, 90*time.Second)
		defer cancel()
		_ = m.SyncDialogs(sctx)
	}()
	return nil
}

// WaitError is a refusal from Telegram that carries how long to wait, so the
// interface can count down instead of showing a dead end.
type WaitError struct {
	D time.Duration
}

func (e *WaitError) Error() string {
	secs := int(e.D.Seconds())
	if secs <= 0 {
		return "Telegram is rate limiting this account, try again shortly"
	}
	return fmt.Sprintf("too many attempts, Telegram asks you to wait %s", humanWait(e.D))
}

func humanWait(d time.Duration) string {
	total := int(d.Seconds())
	if total < 60 {
		return fmt.Sprintf("%d seconds", total)
	}
	mins := total / 60
	secs := total % 60
	if secs == 0 {
		if mins == 1 {
			return "1 minute"
		}
		return fmt.Sprintf("%d minutes", mins)
	}
	return fmt.Sprintf("%d:%02d", mins, secs)
}

// humanError turns the errors a person can actually hit during login into
// sentences. Anything else is passed through untouched rather than guessed at.
func humanError(err error) error {
	if err == nil {
		return nil
	}
	// A flood wait carries its own delay in the type name; take it before the
	// named cases so the countdown is used whenever Telegram sends one.
	if d, ok := tgerr.AsFloodWait(err); ok && d > 0 {
		return &WaitError{D: d}
	}
	switch {
	case errors.Is(err, auth.ErrPasswordInvalid), tgerr.Is(err, "PASSWORD_HASH_INVALID"):
		return errors.New("that password is not correct")
	case tgerr.Is(err, "SRP_PASSWORD_CHANGED"):
		return errors.New("the two-step password changed, enter the current password")
	case tgerr.Is(err, "SRP_ID_INVALID"):
		return errors.New("the password request expired, start sign-in again")
	case tgerr.Is(err, "PHONE_CODE_INVALID"):
		return errors.New("that login code is not correct")
	case tgerr.Is(err, "PHONE_CODE_EXPIRED"):
		return errors.New("that login code has expired, ask for a new one")
	case tgerr.Is(err, "PHONE_CODE_EMPTY"):
		return errors.New("enter the code Telegram sent you")
	case tgerr.Is(err, "PHONE_NUMBER_INVALID"):
		return errors.New("that phone number does not look right, use the international format")
	case tgerr.Is(err, "PHONE_NUMBER_BANNED"):
		return errors.New("Telegram has banned this phone number")
	case tgerr.Is(err, "PHONE_NUMBER_FLOOD"):
		return errors.New("too many codes were asked for this number, wait before asking for another")
	case tgerr.Is(err, "PHONE_NUMBER_OCCUPIED"):
		return errors.New("that number is already on another account")
	case tgerr.Is(err, "PHONE_CODE_HASH_EMPTY"):
		return errors.New("ask for a new code, that one is out of date")
	// gotd names the type FLOOD_WAIT_<seconds>, never plain FLOOD, so the old
	// exact match never ran and a flood wait reached the screen as a raw error.
	case tgerr.Is(err, "FLOOD") || tgerr.Is(err, "FLOOD_WAIT"):
		if d, ok := tgerr.AsFloodWait(err); ok {
			return &WaitError{D: d}
		}
		return errors.New("too many attempts, wait a few minutes and try again")
	case tgerr.Is(err, "AUTH_RESTART"):
		return errors.New("the login expired, start again with your phone number")
	}
	// Anything else that Telegram named is still a sentence, with the raw name
	// kept in the log. A transport error on screen tells the person nothing and
	// looks like the app broke.
	if e, ok := tgerr.As(err); ok {
		if diag.Enabled(diag.LevelDebug) {
			log.Printf("uno: telegram refused: %s (%d): %v", e.Type, e.Code, err)
		} else {
			// The raw error is the field that can echo a parameter back, so it
			// is written only when the log level is already debug.
			log.Printf("uno: telegram refused: %s (%d)", e.Type, e.Code)
		}
		// The person gets the sentence. Telegram's name for the refusal is in
		// the log, where it is useful, and not on the screen, where it is not.
		return errors.New(sentenceFor(e.Type))
	}
	// A failure that Telegram did not name is passed through as it is: it is
	// a network or transport problem and the message is already the truth.
	diag.LogError("uno: request failed", err)
	return err
}

// sentenceFor turns the RPC error names people actually hit into words.
func sentenceFor(kind string) string {
	switch kind {
	case "USERNAME_INVALID", "USERNAME_NOT_OCCUPIED":
		return "that link points at a chat that does not exist"
	case "INVITE_HASH_EXPIRED":
		return "that invite has expired, ask for a new one"
	case "INVITE_HASH_INVALID", "INVITE_HASH_EMPTY":
		return "that invite link is not valid"
	case "CHANNEL_PRIVATE":
		return "that chat is private"
	case "CHANNEL_INVALID", "PEER_ID_INVALID":
		return "that chat cannot be opened from here"
	case "CHAT_ADMIN_REQUIRED":
		return "you need to be an admin in that chat for this"
	case "CHAT_WRITE_FORBIDDEN":
		return "you cannot write in that chat"
	case "STICKERSET_INVALID":
		return "that sticker set does not exist"
	case "CHATLISTS_TOO_MUCH":
		return "you have too many folders already"
	case "FOLDER_ID_INVALID", "FILTER_ID_INVALID":
		return "that folder link is not valid"
	case "MSG_ID_INVALID":
		return "that message is not there any more"
	case "PHONE_PASSWORD_PROTECTED":
		return "this account has a two-step password, enter it to continue"
	case "USER_DEACTIVATED_BAN", "USER_DEACTIVATED":
		return "this account has been deactivated"
	case "SESSION_EXPIRED", "SESSION_REVOKED":
		return "this session is no longer valid, sign in again"
	}
	return "Telegram would not do that"
}

// isPasswordNeeded reports whether Telegram answered a sign-in with "you need
// the two-step password". gotd returns its own sentinel here, whose message is
// just "2FA required", so matching on the RPC error name alone is not enough -
// that mistake is what showed Bilal a raw error instead of a password screen.
func isPasswordNeeded(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, auth.ErrPasswordAuthNeeded) {
		return true
	}
	if tgerr.Is(err, "SESSION_PASSWORD_NEEDED") {
		return true
	}
	msg := err.Error()
	return contains(msg, "SESSION_PASSWORD_NEEDED") || contains(msg, "2FA required")
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (func() bool {
		for i := 0; i+len(sub) <= len(s); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	})()
}

// errCatchUpPartial says the chat list came back and at least one chat's
// history did not. It is its own outcome rather than a plain failure: the
// reader has a current chat list and stale history, which is worth saying
// plainly instead of calling the whole pass a failure.
var errCatchUpPartial = errors.New("catch-up left some chat history unrefreshed")

// catchUpPace is the gap between the chats a catch-up re-fetches, the same
// idea as dialogPace and scanPace.
const catchUpPace = 150 * time.Millisecond

// catchUp pulls the newest page of the most recent chats after a connect. It is
// the bounded re-fetch that fills in what the update difference does not carry:
// a chat the difference skipped, or history that moved on without an update the
// client kept. The difference itself runs through gotd's updates.Manager with
// the pts counter this build does keep (see updatestate.go), so the two can
// overlap on the same message and must agree on what lands.
//
// It returns nil only when every chat in its window landed. One that did not is
// reported through errCatchUpPartial, because the chat list this ran after is
// already current and a caller that hears nothing would take that as a finished
// catch-up.
func (m *Manager) catchUp(ctx context.Context) error {
	dialogs, err := m.st.Dialogs()
	if err != nil {
		return fmt.Errorf("%w: the chat list it just refreshed could not be read: %v", errCatchUpPartial, err)
	}
	if len(dialogs) == 0 {
		// A fresh account has no chats to re-fetch. Nothing failed.
		return nil
	}
	limit := 20
	if len(dialogs) < limit {
		limit = len(dialogs)
	}
	attempted, refreshed := 0, 0
	for _, d := range dialogs[:limit] {
		if ctx.Err() != nil {
			break
		}
		// One request at a time, after the shared flood gate and with a gap
		// between chats, the way the chat-list pages and the Vault scan go out.
		// Twenty chats fired back to back on every connect is the cheapest way
		// to earn the session's first flood wait, and that wait then lands on
		// the gate every other request shares.
		if !m.gate.Wait(func() bool { return ctx.Err() != nil }) {
			break
		}
		if attempted > 0 {
			select {
			case <-ctx.Done():
			case <-time.After(catchUpPace):
			}
		}
		if ctx.Err() != nil {
			break
		}
		attempted++
		ok := false
		for {
			_, err := m.historyForCatchUp(ctx, d.PeerKey, 0, 20)
			if err == nil {
				ok = true
				break
			}
			// A throttle is not this chat's failure: pause the shared gate and
			// ask for the same chat again once the pause is over. Any other
			// error leaves the chat for the next connect.
			wait, isFlood := tgerr.AsFloodWait(err)
			if !isFlood {
				break
			}
			m.gate.Note(wait, "catch-up flood wait")
			if !m.gate.Wait(func() bool { return ctx.Err() != nil }) {
				break
			}
		}
		if ok {
			refreshed++
		}
	}
	// A pass that was abandoned is not a pass that succeeded, however far it
	// got: the chats it never reached are exactly the ones this exists for. The
	// caller suppresses this when its own context ended, so a cancelled pass
	// stays quiet in the log without the pass pretending it finished.
	if err := ctx.Err(); err != nil {
		return err
	}
	if ctx.Err() == nil {
		log.Printf("uno: catch-up refreshed %d of %d chats", refreshed, attempted)
	}
	if refreshed > 0 && ctx.Err() == nil {
		m.hub.Publish(Event{Type: "dialogs", Data: nil})
	}
	if refreshed < attempted {
		return fmt.Errorf("%w: %d of %d chats", errCatchUpPartial, attempted-refreshed, attempted)
	}
	return nil
}

// currentUpdater is the loop updates are routed through, or nil between
// connections.
func (m *Manager) currentUpdater() updateApplier {
	m.updaterMu.Lock()
	defer m.updaterMu.Unlock()
	return m.updater
}
