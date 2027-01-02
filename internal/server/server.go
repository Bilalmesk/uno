// Package server exposes Uno's local HTTP API and the embedded UI. It listens
// on loopback only: the client talks to Telegram directly, so nothing here is
// meant to be reachable from the network.
package server

import (
	"bytes"
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gotd/td/tgerr"

	"uno/internal/catalog/tmdb"
	"uno/internal/config"
	"uno/internal/diag"
	"uno/internal/nativeexport"
	"uno/internal/store"
	"uno/internal/stream"
	"uno/internal/tg"
	"uno/internal/update"
	"uno/web"
)

// Version and Commit describe the build. Commit is filled in at link time:
//
//	go build -ldflags "-X uno/internal/server.Commit=$(git rev-parse --short HEAD)"
var (
	Version = "0.1.82"
	Commit  = "dev"
)

// Server wires the HTTP API to the manager and the store.
type Server struct {
	cfg config.Config
	dir string
	st  *store.Store
	mgr *tg.Manager
	// uploads is the same manager seen through the narrow interface the upload
	// routes use. It is a separate field so a test can replace only this and
	// drive the real handlers.
	uploads uploadSender
	// joinReq is the two join-request calls this server makes. A field rather
	// than a direct call on mgr so the route's status contract can be driven by
	// a fake: the mapping from an error to a status is user-visible, and it is
	// the part that goes wrong quietly.
	// dialogSync is the chat-list walk the sync route runs. A field rather than
	// a direct call on mgr so the route's answer to a walk that is already
	// running can be driven by a fake: whether a redundant refresh waits for
	// that walk or answers from the cache is the difference between a window
	// that says "busy" to everything and one that keeps working.
	dialogSync func(context.Context) error
	// historyReload answers what a reload of one chat actually recovered. A
	// field for the same reason as the rest: "nothing to recover", "recovered
	// all of it" and "recovered part of it" are three different things to tell
	// the reader, and the route's answer to each is a contract.
	historyReload func(context.Context, string) (tg.ChannelRecovery, error)
	// search answers the local cache search. A field rather than a call on st so
	// the route's status contract can be driven by a fake: a store read that
	// fails is the server's own problem and must not be reported as a bad query,
	// and that mapping is the part that goes wrong quietly.
	search      func(query, peerKey string, limit int) ([]store.SearchHit, error)
	joinReq     joinRequestManager
	peerActions peerActionManager
	// protection answers whether a message may leave the app. A field rather
	// than a direct call on mgr so the route's fail-closed behaviour can be
	// driven by a fake: an answer that could not be obtained must withhold, and
	// that is the part a test has to pin.
	protection messageProtectionSource
	// discussion answers where a post's comments live. A field for the same
	// reason as the rest: which status the page sees for "no discussion",
	// "banned" and "offline" is a contract, not an implementation detail.
	discussion discussionSource
	// replySource answers a quote whose original the page does not hold, so the
	// row can draw it in place instead of asking a person to press.
	replySource replySource
	// topics answers a forum's topic list. A field for the same reason: "not a
	// forum" and "no topics yet" are different answers to the page.
	topics topicSource
	// pins answers a chat's pinned message ids. A field for the same reason: an
	// offline core and a chat with nothing pinned are different answers.
	pins pinListSource
	// translate is Telegram's own translation, through the account that is
	// signed in. A field for the same reason as the rest: the route's answer to
	// an offline core or a refusal is a sentence a person reads.
	botCommands botCommandsSource
	translate   translateSource
	shot        shotSource
	draft       draftSaver
	stories     storyManager
	everywhere  everywhereSearchManager
	// mediaStreams starts a media fetch that answers before the file is whole.
	// A field for the same reason as the rest: whether the player is given an
	// address at once or after the last byte is the difference this route is
	// about, and a test has to be able to pin it without a Telegram session.
	mediaStreams mediaStreamManager
	hub          *tg.Hub
	stream       *stream.Server
	updates      *update.Client
	tmdb         *tmdb.Client
	tmdbMu       sync.Mutex
	mux          *http.ServeMux
	uploadStages uploadStages
}

// New builds the server and registers every route.
func New(cfg config.Config, dir string, st *store.Store, mgr *tg.Manager, hub *tg.Hub, media *stream.Server) *Server {
	s := &Server{cfg: cfg, dir: dir, st: st, search: st.SearchPeer, mgr: mgr, uploads: mgr, joinReq: mgr, peerActions: mgr, protection: mgr, discussion: mgr, replySource: mgr, topics: mgr, pins: mgr, botCommands: mgr, translate: mgr, shot: mgr, draft: mgr, stories: mgr, everywhere: mgr, mediaStreams: mgr, hub: hub, stream: media, updates: update.NewClient(), tmdb: tmdb.New(), mux: http.NewServeMux()}

	s.mux.HandleFunc("GET /api/state", s.handleState)
	s.mux.HandleFunc("POST /api/setup", s.handleSetup)
	s.mux.HandleFunc("POST /api/auth/phone", s.handlePhone)
	s.mux.HandleFunc("POST /api/auth/qr", s.handleQRLogin)
	s.mux.HandleFunc("POST /api/auth/code", s.handleCode)
	s.mux.HandleFunc("POST /api/auth/password", s.handlePassword)
	s.mux.HandleFunc("POST /api/auth/password/back", s.handlePasswordBack)
	s.mux.HandleFunc("POST /api/auth/resend", s.handleResend)
	s.mux.HandleFunc("POST /api/auth/call", s.handleCall)
	s.mux.HandleFunc("POST /api/auth/signup", s.handleSignup)
	s.mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	s.mux.HandleFunc("POST /api/auth/logout-cleanup", s.handleLogoutCleanup)
	s.mux.HandleFunc("GET /api/dialogs", s.handleDialogs)
	s.mux.HandleFunc("POST /api/dialog/action", s.handleDialogAction)
	s.mux.HandleFunc("POST /api/sync", s.handleSync)
	s.mux.HandleFunc("GET /api/support-report", s.handleSupportReport)
	s.mux.HandleFunc("GET /api/diagnostics", s.handleSupportReport) // compatibility: still only typed data
	s.mux.HandleFunc("GET /api/log", s.handleLog)
	s.mux.HandleFunc("POST /api/open-link", s.handleOpenLink)
	s.mux.HandleFunc("POST /api/channel/join", s.handleChannelJoin)
	s.mux.HandleFunc("GET /api/join-requests", s.handleJoinRequests)
	s.mux.HandleFunc("POST /api/join-requests/decide", s.handleJoinRequestDecision)
	s.mux.HandleFunc("POST /api/invites/create", s.handleCreateInvite)
	s.mux.HandleFunc("GET /api/member-bans", s.handleBanMembers)
	s.mux.HandleFunc("POST /api/member-bans", s.handleBanDecision)
	s.mux.HandleFunc("POST /api/member-restrictions", s.handleRestrictMember)
	s.mux.HandleFunc("GET /api/admin-rights", s.handleReviewAdmin)
	s.mux.HandleFunc("POST /api/admin-rights", s.handleEditAdmin)
	s.mux.HandleFunc("POST /api/folder/add", s.handleFolderAdd)
	s.mux.HandleFunc("GET /api/messages", s.handleMessages)
	s.mux.HandleFunc("POST /api/history/reload", s.handleHistoryReload)
	s.mux.HandleFunc("GET /api/messages/oldest", s.handleOldestHistory)
	s.mux.HandleFunc("POST /api/message-protection", s.handleMessageProtection)
	s.mux.HandleFunc("POST /api/translate", s.handleTranslate)
	s.mux.HandleFunc("POST /api/message-shot/verify", s.handleShotVerification)
	s.mux.HandleFunc("GET /api/scheduled", s.handleScheduled)
	s.mux.HandleFunc("GET /api/peer-profile", s.handlePeerProfile)
	s.mux.HandleFunc("GET /api/members", s.handlePeerMembers)
	s.mux.HandleFunc("GET /api/admin-log", s.handleAdminLog)
	s.mux.HandleFunc("GET /api/peer-profile/gifts", s.handleProfileGifts)
	s.mux.HandleFunc("POST /api/peer-profile/block", s.handlePeerBlock)
	s.mux.HandleFunc("POST /api/peer-profile/call-reminder", s.handleCallReminder)
	s.mux.HandleFunc("POST /api/peer-profile/group-defaults", s.handleGroupDefaults)
	s.mux.HandleFunc("POST /api/peer-profile/report", s.handlePeerReport)
	s.mux.HandleFunc("POST /api/peer-profile/contact", s.handlePeerContactAdd)
	s.mux.HandleFunc("GET /api/bot/intro", s.handleBotIntro)
	s.mux.HandleFunc("GET /api/bot/commands", s.handleBotCommands)
	s.mux.HandleFunc("POST /api/bot/start", s.handleBotStart)
	s.mux.HandleFunc("POST /api/send", s.handleSend)
	s.mux.HandleFunc("POST /api/read", s.handleRead)
	s.mux.HandleFunc("POST /api/read-partial", s.handleReadPartial)
	s.mux.HandleFunc("GET /api/privacy/read-time", s.handleReadTimePrivacy)
	s.mux.HandleFunc("PUT /api/privacy/read-time", s.handleReadTimePrivacy)
	s.mux.HandleFunc("GET /api/profile/self", s.handleMyProfile)
	s.mux.HandleFunc("PUT /api/profile/self", s.handleMyProfile)
	s.mux.HandleFunc("GET /api/account/sessions", s.handleSessions)
	s.mux.HandleFunc("POST /api/account/sessions/end", s.handleSessions)
	s.mux.HandleFunc("POST /api/delete", s.handleDelete)
	s.mux.HandleFunc("POST /api/pin", s.handlePin)
	s.mux.HandleFunc("GET /api/discussion", s.handleDiscussion)
	s.mux.HandleFunc("GET /api/reply-source", s.handleReplySource)
	s.mux.HandleFunc("GET /api/topics", s.handleTopics)
	s.mux.HandleFunc("GET /api/pins", s.handlePins)
	s.mux.HandleFunc("POST /api/message/hide", s.handleHideMessage)
	s.mux.HandleFunc("POST /api/react", s.handleReact)
	s.mux.HandleFunc("POST /api/bot-button", s.handleBotButton)
	s.mux.HandleFunc("POST /api/edit", s.handleEdit)
	s.mux.HandleFunc("POST /api/forward", s.handleForward)
	s.mux.HandleFunc("POST /api/typing", s.handleTyping)
	s.mux.HandleFunc("POST /api/draft", s.handleDraft)
	s.mux.HandleFunc("GET /api/stories", s.handleStories)
	s.mux.HandleFunc("POST /api/stories/view", s.handleStoryView)
	s.mux.HandleFunc("GET /api/story/media", s.handleStoryMedia)
	s.mux.HandleFunc("POST /api/call", s.handleOutgoingCall)
	s.mux.HandleFunc("POST /api/call/camera-intent", s.handleCallCameraIntent)
	s.mux.HandleFunc("POST /api/call/end", s.handleEndOutgoingCall)
	s.mux.HandleFunc("POST /api/vote", s.handleVote)
	s.mux.HandleFunc("GET /api/ghost", s.handleGhostGet)
	s.mux.HandleFunc("POST /api/ghost", s.handleGhostSet)
	s.mux.HandleFunc("GET /api/keep", s.handleKeepGet)
	s.mux.HandleFunc("POST /api/keep", s.handleKeepSet)
	s.mux.HandleFunc("GET /api/premium", s.handlePremiumGet)
	s.mux.HandleFunc("POST /api/premium", s.handlePremiumSet)
	s.mux.HandleFunc("GET /api/storage/media", s.handleCachedMedia)
	s.mux.HandleFunc("POST /api/storage/media/clear", s.handleClearCachedMedia)
	s.mux.HandleFunc("GET /api/client-identity", s.handleClientIdentityGet)
	s.mux.HandleFunc("POST /api/client-identity", s.handleClientIdentitySet)
	s.mux.HandleFunc("GET /api/effects", s.handleEffects)
	s.mux.HandleFunc("GET /api/auto-download", s.handleAutoDownloadGet)
	s.mux.HandleFunc("POST /api/auto-download", s.handleAutoDownloadSet)
	s.mux.HandleFunc("GET /api/proxy", s.handleProxyGet)
	s.mux.HandleFunc("POST /api/proxy", s.handleProxySet)
	s.mux.HandleFunc("POST /api/proxy/test", s.handleProxyTest)
	s.mux.HandleFunc("POST /api/upload", s.handleUpload)
	s.mux.HandleFunc("POST /api/upload-b64", s.handleUploadBase64)
	s.mux.HandleFunc("POST /api/large-upload/begin", s.handleLargeUploadBegin)
	s.mux.HandleFunc("POST /api/large-upload/chunk", s.handleLargeUploadChunk)
	s.mux.HandleFunc("POST /api/large-upload/cancel", s.handleLargeUploadCancel)
	s.mux.HandleFunc("POST /api/large-upload/send", s.handleLargeUploadSend)
	s.mux.HandleFunc("GET /api/media", s.handleMedia)
	s.mux.HandleFunc("GET /api/play", s.handlePlay)
	s.mux.HandleFunc("POST /api/media-stop", s.handleMediaStop)
	// Where a video was left, so closing the player or the app does not cost a place.
	s.mux.HandleFunc("GET /api/playback", s.handlePlaybackPlace)
	s.mux.HandleFunc("POST /api/playback", s.handlePlaybackPlace)
	s.mux.HandleFunc("GET /api/playback/next", s.handleNextEpisode)
	s.mux.HandleFunc("POST "+nativeexport.Path, s.handleVideoSave)
	s.mux.HandleFunc("GET /api/vault/tmdb", s.handleTMDBSettings)
	s.mux.HandleFunc("PUT /api/vault/tmdb", s.handleTMDBSettings)
	s.mux.HandleFunc("DELETE /api/vault/tmdb", s.handleTMDBSettings)
	s.mux.HandleFunc("POST /api/vault/tmdb/search", s.handleTMDBSearch)
	s.mux.HandleFunc("GET /api/vault", s.handleVault)
	s.mux.HandleFunc("GET /api/vault/stats", s.handleVaultIndexStats)
	// Every channel at once: the Vault reads one chat at a time, and this is the
	// list that says which channels are worth opening.
	s.mux.HandleFunc("GET /api/vault/channels", s.handleVaultChannels)
	s.mux.HandleFunc("POST /api/vault/scan", s.handleVaultScan)
	s.mux.HandleFunc("POST /api/vault/download", s.handleVaultDownload)
	// One season at one quality: GET prices it, POST queues it.
	s.mux.HandleFunc("GET /api/vault/bulk", s.handleVaultBulk)
	s.mux.HandleFunc("POST /api/vault/bulk", s.handleVaultBulk)
	s.mux.HandleFunc("POST /api/vault/match", s.handleVaultMatch)
	s.mux.HandleFunc("GET /api/downloads", s.handleDownloads)
	s.mux.HandleFunc("POST /api/downloads/action", s.handleDownloadAction)
	s.mux.HandleFunc("POST /api/probe-result", s.handleProbeResult)
	s.mux.HandleFunc("GET /api/avatar", s.handleAvatar)
	// The window talks to the core over a pipe that carries JSON, not bytes,
	// so the same two files are also served encoded. Without these the page
	// asked for a picture and got nothing it could decode.
	s.mux.HandleFunc("GET /api/media-b64", s.handleMediaBase64)
	s.mux.HandleFunc("GET /api/emoji", s.handleEmoji)
	s.mux.HandleFunc("GET /api/stickers", s.handleStickerPacks)
	s.mux.HandleFunc("POST /api/sticker-search", s.handleStickerSearch)
	s.mux.HandleFunc("POST /api/sticker-collection", s.handleStickerCollection)
	s.mux.HandleFunc("GET /api/sticker-set", s.handleStickerSet)
	s.mux.HandleFunc("GET /api/sticker", s.handleSticker)
	s.mux.HandleFunc("POST /api/send-sticker", s.handleSendSticker)
	s.mux.HandleFunc("GET /api/avatar-b64", s.handleAvatarBase64)
	s.mux.HandleFunc("GET /api/search", s.handleSearch)
	s.mux.HandleFunc("GET /api/search/public", s.handlePublicSearch)
	s.mux.HandleFunc("GET /api/search/everywhere", s.handleEverywhereSearch)
	s.mux.HandleFunc("GET /api/events", s.handleEvents)
	s.mux.HandleFunc("GET /api/about", s.handleAbout)
	s.mux.HandleFunc("GET /api/updates/latest", s.handleLatestUpdate)
	s.mux.HandleFunc("GET /api/updates/current", s.handleInstalledRelease)

	if sub, err := fs.Sub(web.FS, "static"); err == nil {
		s.mux.Handle("GET /", http.FileServer(http.FS(sub)))
	}
	return s
}

// Handler returns the router, so the same routes can be driven over IPC
// without a listening socket.
func (s *Server) Handler() http.Handler { return s.mux }

// Serve runs the HTTP server on ln.
func (s *Server) Serve(ln net.Listener) error {
	return s.ServeGuarded(ln, nil)
}

// ServeGuarded is Serve with a wrapper around the whole router, which is how
// the standalone server gets its token, Host and Origin checks. The packaged app
// does not use this path: it talks over a pipe.
func (s *Server) ServeGuarded(ln net.Listener, wrap func(http.Handler) http.Handler) error {
	var handler http.Handler = s.mux
	if wrap != nil {
		handler = wrap(handler)
	}
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}
	return srv.Serve(ln)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// errCacheSearchFailed is what the page is told when the local store could not
// be read. It is deliberately not the store's error: that one is logged, and
// this one is the whole of what leaves the process.
var errCacheSearchFailed = errors.New("the local search could not answer")

func fail(w http.ResponseWriter, status int, err error) {
	// A rate limit carries its own wait, so the interface can count down and
	// re-enable the button instead of leaving a sentence and a dead end.
	var wait *tg.WaitError
	if errors.As(err, &wait) {
		writeJSON(w, status, map[string]any{
			"error":       err.Error(),
			"retry_after": int(wait.D.Seconds()),
		})
		return
	}
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func decode(r *http.Request, v any) error {
	defer io.Copy(io.Discard, io.LimitReader(r.Body, 1<<20))
	return json.NewDecoder(r.Body).Decode(v)
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	status := s.mgr.Status()
	if !probeEnabled() && !protectionProbeEnabled() {
		writeJSON(w, http.StatusOK, status)
		return
	}
	// The build's playback probe needs the page to know it is a probe. The flag
	// only ever appears when the process was started for one.
	raw, err := json.Marshal(status)
	if err != nil {
		writeJSON(w, http.StatusOK, status)
		return
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		writeJSON(w, http.StatusOK, status)
		return
	}
	if probeEnabled() {
		out["media_probe"] = true
	}
	// The protection probe asks the page to make exactly one protection request
	// at boot, so the request's arrival at the core can be read from the log.
	// A page that could not reach the core leaves no such line.
	if protectionProbeEnabled() {
		out["protection_probe"] = true
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleAbout(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"name":        "Uno",
		"version":     Version,
		"commit":      Commit,
		"author":      "Bilal",
		"description": "An unofficial Telegram client for the desktop.",
		"license":     "GPL-3.0",
		"telegram":    "This app uses the Telegram API and is part of the Telegram ecosystem.",
	})
}

func (s *Server) handleSetup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		APIID   int    `json:"api_id"`
		APIHash string `json:"api_hash"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if err := s.mgr.SetCredentials(req.APIID, strings.TrimSpace(req.APIHash)); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

func (s *Server) handleQRLogin(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	image, err := s.mgr.QRLogin(ctx)
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"image": image, "status": s.mgr.Status()})
}

func (s *Server) handlePhone(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Phone string `json:"phone"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	if err := s.mgr.SendCode(ctx, strings.TrimSpace(req.Phone)); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

func (s *Server) handleCode(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code string `json:"code"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	if err := s.mgr.SignIn(ctx, strings.TrimSpace(req.Code)); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

// handleResend sends the login code again.
func (s *Server) handleResend(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if err := s.mgr.ResendCode(ctx); err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

// handleCall asks for the code by phone call.
func (s *Server) handleCall(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if err := s.mgr.RequestCallCode(ctx); err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

// handleSignup creates the account for a number Telegram said has none.
func (s *Server) handleSignup(w http.ResponseWriter, r *http.Request) {
	var req struct {
		FirstName string `json:"first_name"`
		LastName  string `json:"last_name"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	if err := s.mgr.SignUp(ctx, req.FirstName, req.LastName); err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

func (s *Server) handlePasswordBack(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !readExactFields(http.MaxBytesReader(w, r.Body, 32), map[string]any{}) {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	status, ok := s.mgr.LeavePasswordStep()
	if !ok {
		http.Error(w, "sign-in step changed", http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handlePassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Password string `json:"password"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	if err := s.mgr.SubmitPassword(ctx, req.Password); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Status())
}

// DialogView is one row of the chat list.
type DialogView struct {
	Peer   store.Peer     `json:"peer"`
	Dialog store.Dialog   `json:"dialog"`
	Last   *store.Message `json:"last,omitempty"`
}

// A row preview needs only a display name, not a full peer or its contact data.
type dialogSender struct {
	Key     string `json:"key"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	Deleted bool   `json:"deleted,omitempty"`
}

func (s *Server) handleDialogs(w http.ResponseWriter, r *http.Request) {
	dialogs, err := s.st.Dialogs()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	peers, previews, err := s.st.DialogPreviews(r.Context())
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	out := make([]DialogView, 0, len(dialogs))
	unresolved := 0
	// A group row names the person who spoke last, and the chat list is painted
	// long before that group's history is ever opened. Without the sender here
	// the name is unknowable for every chat the person has not opened, so the
	// row falls back to showing no speaker at all.
	senders := map[string]dialogSender{}
	seenSender := map[string]bool{}
	var missingSenders []string
	for _, d := range dialogs {
		peer, found := peers[d.PeerKey]
		if !found {
			// A dialog whose peer row is missing still belongs on screen: an
			// empty list that hides its own cause is worse than a bare row.
			unresolved++
			peer = store.Peer{Key: d.PeerKey, Title: d.PeerKey, Kind: store.KindUser}
		}
		view := DialogView{Peer: peer, Dialog: d, Last: previews[d.PeerKey]}
		if last := view.Last; last != nil {
			group := peer.Kind == store.KindChat || peer.Group
			if key := last.SenderKey; group && !last.Out && key != "" && key != d.PeerKey && !seenSender[key] {
				seenSender[key] = true
				sender, found := peers[key]
				if found {
					senders[key] = dialogSender{Key: key, Kind: sender.Kind, Title: sender.Title, Deleted: sender.Deleted}
				} else {
					missingSenders = append(missingSenders, key)
				}
			}
		}
		out = append(out, view)
	}
	// Names are optional preview hints. Keep the cached list usable if
	// identity lookup fails, and only expose the same limited sender fields.
	extra, err := s.st.PeersByKeys(r.Context(), missingSenders)
	if err != nil {
		log.Printf("uno: could not read dialog senders: %v", err) // logscan:allow this error is this app's own cache read, and SQLite names tables and columns rather than row values
	}
	for key, sender := range extra {
		senders[key] = dialogSender{Key: key, Kind: sender.Kind, Title: sender.Title, Deleted: sender.Deleted}
	}
	payload := map[string]any{"dialogs": out, "unresolved_peers": unresolved}
	if len(senders) > 0 {
		payload["senders"] = senders
	}
	if folders, err := s.st.ChatFolders(); err != nil {
		diag.LogError("uno: could not read cached Telegram folders", err)
	} else {
		payload["chat_folders"] = folders
	}
	writeJSON(w, http.StatusOK, payload)
}

// syncDialogsNow runs the chat-list walk this route serves.
func (s *Server) syncDialogsNow(ctx context.Context) error {
	if s.dialogSync != nil {
		return s.dialogSync(ctx)
	}
	return s.mgr.SyncDialogs(ctx)
}

// handleSync pulls the chat list now and returns it, so a caller can show the
// result or the error instead of an empty screen.
//
// A refresh that finds a walk already running answers from the cache at once.
// Waiting for that walk is what made a redundant refresh expensive: the request
// held one of the eight IPC slots for as long as the walk ran, so a handful of
// refreshes took the pool and every other request - one that needed nothing
// from Telegram included - was refused as "busy". The answer a redundant
// refresh can give is the list already on screen, so it gives it, and the
// running walk publishes what it finds when it is done.
func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	syncErr := s.syncDialogsNow(ctx)
	dialogs, err := s.st.Dialogs()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	payload := map[string]any{"dialogs": len(dialogs), "status": s.mgr.Status()}
	// A refresh that found the walk already running is not a failure of the chat
	// list: the running walk publishes what it finds. Answering an error here is
	// what showed a chat list that was busy with itself as a broken chat list.
	if errors.Is(syncErr, tg.ErrDialogSyncBusy) {
		payload["refreshing"] = true
		if len(dialogs) == 0 {
			// Nothing cached to answer with, so the caller has to know the list
			// is still coming rather than read an empty one as the result.
			payload["error"] = "Uno is still loading your chats."
			payload["code"] = "dialogs_loading"
			writeJSON(w, http.StatusServiceUnavailable, payload)
			return
		}
		writeJSON(w, http.StatusOK, payload)
		return
	}
	if syncErr != nil {
		payload["error"] = syncErr.Error()
		writeJSON(w, http.StatusBadGateway, payload)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

// handleOpenLink resolves a Telegram link inside the app and tells the caller
// what to do with anything else.
func (s *Server) handleOpenLink(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL           string                `json:"url"`
		Confirmed     bool                  `json:"confirmed"`
		InvitePreview *tg.ChatInvitePreview `json:"invite_preview"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	link := tg.ParseLinkEx(req.URL)
	if link.Kind != tg.LinkTelegram {
		writeJSON(w, http.StatusOK, map[string]any{"kind": link.Kind, "message": link.What})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if link.Invite != "" {
		if req.Confirmed && req.InvitePreview == nil {
			fail(w, http.StatusBadRequest, errors.New("Open the Telegram invite before confirming it."))
			return
		}
		preview := req.InvitePreview
		if !req.Confirmed {
			preview = nil // A preview alone does not authorize a join.
		}
		result, err := s.mgr.ResolveChatInvite(ctx, link.Invite, preview)
		if err != nil {
			fail(w, http.StatusBadGateway, err)
			return
		}
		if result.Preview != nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"kind": "confirm", "action": "join_chat", "invite_preview": result.Preview,
			})
			return
		}
		out := map[string]any{"kind": tg.LinkTelegram, "peer": result.Peer, "invite_status": result.Status}
		if result.Peer != "" {
			if details, err := s.st.GetPeer(result.Peer); err == nil {
				out["peer_details"] = details
			}
		}
		writeJSON(w, http.StatusOK, out)
		return
	}
	// A folder link opens its own dialog: what the folder carries is read here,
	// and nothing is joined until the dialog's button asks for it.
	if link.Chatlist != "" {
		preview, err := s.mgr.PreviewFolderLink(ctx, link.Chatlist)
		if err != nil {
			fail(w, http.StatusBadGateway, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"kind": "confirm", "action": "add_folder", "folder": preview,
		})
		return
	}
	// Opening a conversation is read-only. Invite/folder membership and
	// installed packs must never change without a second, explicit step.
	action := ""
	switch {
	case link.StickerSet != "":
		action = "install_pack"
	}
	if action != "" && !req.Confirmed {
		writeJSON(w, http.StatusOK, map[string]any{"kind": "confirm", "action": action})
		return
	}
	peer, post, canJoin, err := s.mgr.OpenLink(ctx, link)
	if err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	// Username channel posts also need the exact live post before showing
	// cached history. The resolver never fetches a separate latest page.
	verifyPost := link.Post > 0 && strings.HasPrefix(peer, "channel:")
	out := map[string]any{"kind": tg.LinkTelegram, "peer": peer, "post": post, "action": action, "verify_link_access": verifyPost, "can_join": canJoin}
	if canJoin {
		if pending, unconfirmed := s.mgr.ChannelJoinPreview(peer); pending {
			out["join_pending"] = true
		} else if unconfirmed {
			out["join_unconfirmed"] = true
		}
	}
	if peer != "" {
		if details, err := s.st.GetPeer(peer); err == nil {
			out["peer_details"] = details
			// A channel that only admits people an admin approves: the button
			// must say what it will actually do.
			if details.JoinRequest {
				out["join_request"] = true
			}
			if details.Bot && link.Start != nil && *link.Start != "" {
				attempt, err := s.mgr.PrepareLinkedBot(peer, *link.Start)
				if err != nil {
					fail(w, http.StatusBadGateway, errors.New("Could not prepare Start for that bot link."))
					return
				}
				out["bot_attempt"] = attempt
			}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// handleLog returns the tail of the core's own log, so a screenshot is not the
// only evidence of what happened.
func (s *Server) handleLog(w http.ResponseWriter, r *http.Request) {
	file, err := os.Open(filepath.Join(s.dir, "uno.log"))
	if err != nil && !os.IsNotExist(err) {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	var raw []byte
	if file != nil {
		defer file.Close()
		// The log can grow for months. Read a bounded snapshot, omitting a
		// partial first record and ignoring anything appended during this read.
		info, err := file.Stat()
		if err != nil {
			fail(w, http.StatusInternalServerError, err)
			return
		}
		start := max(int64(0), info.Size()-(256<<10))
		raw, err = io.ReadAll(io.NewSectionReader(file, start, info.Size()-start))
		if err != nil {
			fail(w, http.StatusInternalServerError, err)
			return
		}
		if start > 0 {
			_, raw, _ = bytes.Cut(raw, []byte{'\n'})
		}
	}
	lines := strings.Split(strings.TrimRight(string(raw), "\n"), "\n")
	if len(lines) > 200 {
		lines = lines[len(lines)-200:]
	}
	writeJSON(w, http.StatusOK, map[string]any{"lines": lines})
}

type messageHistorySource interface {
	Status() tg.Status
	HistoryPage(context.Context, string, int, int) (tg.MessagePage, error)
	HistoryPageInTopic(context.Context, string, int, int, int) (tg.MessagePage, error)
	HistoryAround(context.Context, string, int) ([]store.Message, error)
	HistoryAroundInTopic(context.Context, string, int, int) ([]store.Message, error)
	HistoryUnread(context.Context, string, int) ([]store.Message, int, error)
	HistoryUnreadInTopic(context.Context, string, int, int) ([]store.Message, int, error)
	HistoryAfter(context.Context, string, int, int) ([]store.Message, error)
}

func (s *Server) handleMessages(w http.ResponseWriter, r *http.Request) {
	var history messageHistorySource
	if s.mgr != nil {
		history = s.mgr
	}
	s.serveMessages(w, r, history)
}

func (s *Server) serveMessages(w http.ResponseWriter, r *http.Request, history messageHistorySource) {
	peer := r.URL.Query().Get("peer")
	if peer == "" {
		fail(w, http.StatusBadRequest, errors.New("peer is required"))
		return
	}
	before, _ := strconv.Atoi(r.URL.Query().Get("before"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit == 0 {
		limit = 50
	}
	// A topic is a conversation of its own inside a forum, and the store keys a
	// row by peer: every cached answer below would mix the forum's topics. A
	// topic request is therefore answered from Telegram, and never from the
	// cache, which is the whole reason these routes take the topic at all.
	topic, _ := strconv.Atoi(r.URL.Query().Get("topic"))
	if raw := r.URL.Query().Get("topic"); raw != "" {
		if topic <= 0 || topic > 1<<31-1 {
			fail(w, http.StatusBadRequest, errors.New("topic must be a positive message id"))
			return
		}
		if r.URL.Query().Get("cached") == "1" || r.URL.Query().Get("after") != "" || r.URL.Query().Get("oldest_refill") == "1" {
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, http.StatusBadRequest, map[string]string{"code": "topic_needs_live"})
			return
		}
	}

	var msgs []store.Message
	var err error
	var unreadAnchor int
	// Both page directions must distinguish a fresh response from a fallback.
	refreshFailed := false
	refreshReason := ""
	// A cached unread answer is not a fresh one, and the caller has to be told
	// which it got so a stale count is never presented as the current one.
	var unreadCached bool
	rawAround := r.URL.Query().Get("around")
	oldestRefill := r.URL.Query().Get("oldest_refill") == "1"
	if oldestRefill && (rawAround == "" || !validDialogActionPeer(peer) || r.URL.Query().Get("cached") == "1" || r.URL.Query().Get("linked") == "1" || r.URL.Query().Get("verify_access") == "1" || r.URL.Query().Get("after") != "") {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusBadRequest, map[string]string{"code": "oldest_bad_request"})
		return
	}
	verifyLatest := rawAround == "" && r.URL.Query().Get("verify_access") == "1"
	if verifyLatest && (r.URL.Query().Get("cached") == "1" || history == nil || history.Status().State != tg.StateReady) {
		fail(w, http.StatusServiceUnavailable, errors.New("Reconnect to Telegram before previewing that channel."))
		return
	}
	if oldestRefill {
		id, parseErr := strconv.Atoi(rawAround)
		if parseErr != nil || id <= 0 || id > 1<<31-1 {
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, http.StatusBadRequest, map[string]string{"code": "oldest_bad_request"})
			return
		}
		var verified bool
		msgs, verified = strictOldestRefill(w, r, history, peer, id)
		if !verified {
			return
		}
	} else if rawAround != "" {
		id, parseErr := strconv.Atoi(rawAround)
		if parseErr != nil || id <= 0 {
			fail(w, http.StatusBadRequest, errors.New("around must be a positive message id"))
			return
		}
		if topic <= 0 {
			msgs, err = s.st.MessagesAround(peer, id, 20)
		}
		linked := r.URL.Query().Get("linked") == "1"
		verifyLinkedPeer := linked && r.URL.Query().Get("verify_access") == "1"
		// An unread jump is not a linked post, and it used to be answered from the
		// cache alone. The message a jump aims at is usually the one that arrived
		// while the chat was closed, so it is not in the cache, the cache answer
		// was empty, and the route said 404 - which is why every channel with
		// unread opened on "Could not open the first unread message". A jump asks
		// for the same refill a linked post gets.
		jump := r.URL.Query().Get("refill") == "1"
		if topic > 0 || ((linked || jump) && err == nil && (verifyLinkedPeer || jump || len(msgs) == 0)) {
			if history != nil && history.Status().State == tg.StateReady {
				ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
				defer cancel()
				switch {
				case topic > 0 && jump && !linked:
					msgs, unreadAnchor, err = history.HistoryUnreadInTopic(ctx, peer, topic, id)
				case topic > 0:
					msgs, err = history.HistoryAroundInTopic(ctx, peer, topic, id)
				case jump && !linked:
					msgs, unreadAnchor, err = history.HistoryUnread(ctx, peer, id)
				default:
					msgs, err = history.HistoryAround(ctx, peer, id)
				}
				if errors.Is(err, tg.ErrHistoryRefillStale) {
					// A deletion in the account interrupted this reply.
					// It does not show that the requested post is gone
					// or that any cached copy is now safe to display.
					w.Header().Set("Cache-Control", "no-store")
					writeJSON(w, http.StatusServiceUnavailable, map[string]string{
						"code": "history_refill_stale", "error": tg.ErrHistoryRefillStale.Error(),
					})
					return
				}
				// Only a transport timeout can fall back to a cached unread
				// anchor. Re-read after the wait in case a deletion arrived.
				// Never infer a gap from the nearest row or relax link checks.
				if jump && !linked && topic == 0 && !oldestRefill && r.Context().Err() == nil &&
					r.URL.Query().Get("verify_access") != "1" && (errors.Is(err, context.DeadlineExceeded) ||
					(err != nil && errors.Is(ctx.Err(), context.DeadlineExceeded))) {
					if cached, readErr := s.st.MessagesAround(peer, id, 20); readErr == nil {
						for _, row := range cached {
							if row.PeerKey == peer && row.MsgID == id && !row.Hidden && !row.Deleted && row.TTL == 0 {
								msgs, unreadAnchor, unreadCached, err = cached, 0, true, nil
								break
							}
						}
					}
				}
				if err != nil {
					// A jump that could not be fetched is not "the message is gone":
					// saying so would tell the reader their unread is lost when the
					// only thing that failed was the request.
					if jump && !linked {
						w.Header().Set("Cache-Control", "no-store")
						writeJSON(w, http.StatusBadGateway, map[string]string{
							"code": "jump_unavailable", "error": "Telegram did not answer with the unread window.",
						})
						return
					}
					fail(w, http.StatusBadGateway, err)
					return
				}
			} else if topic > 0 {
				fail(w, http.StatusServiceUnavailable, errors.New("Reconnect to Telegram before opening that topic."))
				return
			} else if verifyLinkedPeer {
				fail(w, http.StatusServiceUnavailable, errors.New("Reconnect to Telegram before opening that private link."))
				return
			}
		}
		if err == nil && len(msgs) == 0 {
			if topic > 0 {
				fail(w, http.StatusNotFound, errors.New("that message is not in that topic"))
			} else if linked {
				fail(w, http.StatusNotFound, errors.New("That Telegram message is not available in this account."))
			} else {
				fail(w, http.StatusNotFound, errors.New("that message is no longer in the cache"))
			}
			return
		}
	} else if rawAfter := r.URL.Query().Get("after"); rawAfter != "" {
		id, parseErr := strconv.Atoi(rawAfter)
		if parseErr != nil || id <= 0 {
			fail(w, http.StatusBadRequest, errors.New("after must be a positive message id"))
			return
		}
		msgs, err = s.st.MessagesAfter(peer, id, limit)
		if err == nil && r.URL.Query().Get("cached") != "1" && history != nil && history.Status().State == tg.StateReady {
			ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
			defer cancel()
			if fetched, ferr := history.HistoryAfter(ctx, peer, id, limit); ferr == nil {
				msgs = fetched
			} else if r.Context().Err() != nil {
				return
			} else {
				// A deletion can race the live request. Never return the
				// pre-request snapshot or vouch for its continuity.
				msgs, err = s.st.MessagesAfter(peer, id, limit)
				refreshFailed = true
				refreshReason = tg.HistoryFailureCategory(ctx, ferr)
				if err == nil && len(msgs) == 0 && !errors.Is(ferr, tg.ErrHistoryRefillStale) {
					fail(w, http.StatusBadGateway, ferr)
					return
				}
			}
		}
	} else if topic <= 0 {
		msgs, err = s.st.Messages(peer, before, limit)
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	var nextBefore *int
	rawAfterPresent := r.URL.Query().Get("after") != ""
	if topic > 0 && rawAround == "" && !rawAfterPresent && (history == nil || history.Status().State != tg.StateReady) {
		fail(w, http.StatusServiceUnavailable, errors.New("Reconnect to Telegram before opening that topic."))
		return
	}
	if rawAround == "" && !rawAfterPresent && r.URL.Query().Get("cached") != "1" && history != nil && history.Status().State == tg.StateReady {
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		started := time.Now()
		var fetched tg.MessagePage
		var ferr error
		if topic > 0 {
			fetched, ferr = history.HistoryPageInTopic(ctx, peer, topic, before, limit)
		} else {
			fetched, ferr = history.HistoryPage(ctx, peer, before, limit)
		}
		if ferr != nil && r.Context().Err() == nil {
			// Support logs need the failure shape, not a chat identity,
			// message cursor, or upstream text (even in debug mode).
			kind := "ready"
			if history.Status().State != tg.StateReady {
				kind = "not_ready"
			}
			code := tg.HistoryFailureCategory(ctx, ferr)
			log.Printf("uno: live history page failed: code=%s elapsed=%s limit=%d state=%s",
				code, time.Since(started).Round(time.Millisecond), limit, kind)
		}
		if ferr == nil {
			msgs, nextBefore = fetched.Messages, &fetched.NextBefore
		} else if topic > 0 {
			// A topic's page cannot fall back to the cache: the cached rows of
			// this peer belong to every topic of the forum at once, and showing
			// them is the mixing this route exists to prevent.
			if r.Context().Err() != nil {
				return
			}
			if errors.Is(ferr, tg.ErrHistoryRefillStale) {
				w.Header().Set("Cache-Control", "no-store")
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{
					"code": "history_refill_stale", "error": tg.ErrHistoryRefillStale.Error(),
				})
				return
			}
			// A topic page that repeated its boundary is a stall, and the reader
			// is told to try again rather than being shown the end of the topic.
			if errors.Is(ferr, tg.ErrTopicPageStalled) {
				w.Header().Set("Cache-Control", "no-store")
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{
					"code": "topic_page_stalled", "error": tg.ErrTopicPageStalled.Error(),
				})
				return
			}
			fail(w, http.StatusBadGateway, ferr)
			return
		} else if r.Context().Err() != nil {
			// The reader switched chats. A second cache lookup would be discarded.
			return
		} else if verifyLatest {
			fail(w, http.StatusBadGateway, ferr)
			return
		} else {
			refreshReason = tg.HistoryFailureCategory(ctx, ferr)
			// The initial cache read can predate a deletion, even when
			// the network failed instead of delivering a rejected reply.
			msgs, err = s.st.Messages(peer, before, limit)
			if err != nil {
				fail(w, http.StatusInternalServerError, err)
				return
			}
			if len(msgs) == 0 && !errors.Is(ferr, tg.ErrHistoryRefillStale) {
				fail(w, http.StatusBadGateway, ferr)
				return
			}
			refreshFailed = true
		}
	}

	keys := make([]string, 0, len(msgs)+1)
	keys = append(keys, peer)
	for _, m := range msgs {
		keys = append(keys, m.SenderKey)
	}
	peers, peerErr := s.st.PeersByKeys(r.Context(), keys)
	if peerErr != nil {
		diag.LogError("uno: could not read history senders", peerErr)
	}
	readInbox, readOutbox, readInboxKnown, err := s.st.HistoryReadMarkers(r.Context(), peer)
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	// A version list is only kept for a message that may have one, and the row
	// enforces that on every write. This is the same rule at the answer, so a
	// row written by an older build cannot send one through the API either: the
	// payload is where "it is hidden in the page" stops being good enough.
	for i := range msgs {
		if !s.st.MayKeepVersion(msgs[i]) {
			msgs[i].EditHistory, msgs[i].PrevText, msgs[i].PrevTS = "", "", 0
		}
	}
	// A quote prints who wrote the message it quotes and its first line from
	// what this device already holds, so the answer travels with the page
	// instead of being fetched when somebody looks at the quote. One page, one
	// lookup; a failure here costs the quotes their text, never the page.
	replies, replyErr := s.st.FillReplyPreviews(r.Context(), peer, msgs)
	if replyErr != nil {
		diag.LogError("uno: could not read quoted messages", replyErr)
	}
	// How many messages this device is holding out of sight in this chat, so the
	// header menu can offer them back without a second request.
	hiddenCount, err := s.st.HiddenCount(peer)
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	body := map[string]any{
		"messages": msgs, "peers": peers, "replies": replies, "hidden_count": hiddenCount,
		"read_outbox": readOutbox, "read_inbox": readInbox, "read_inbox_known": readInboxKnown, "refresh_failed": refreshFailed,
	}
	if unreadAnchor > 0 {
		body["unread_anchor"] = unreadAnchor
	}
	if unreadCached {
		body["unread_cached"] = true
	}
	if oldestRefill {
		body["oldest_anchor_verified"] = true
	}
	if refreshReason != "" {
		body["refresh_reason"] = refreshReason
	}
	if nextBefore != nil {
		body["next_before"] = *nextBefore
	}
	writeJSON(w, http.StatusOK, body)
}

func (s *Server) handleSend(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer     string          `json:"peer"`
		Text     string          `json:"text"`
		ReplyTo  int             `json:"reply_to"`
		Silent   bool            `json:"silent"`
		Entities []tg.TextEntity `json:"entities"`
		// Effect is the message effect to play on the receiving side, or 0.
		Effect int64 `json:"effect"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		fail(w, http.StatusBadRequest, errors.New("message is empty"))
		return
	}
	if err := tg.ValidMessageText(req.Text); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	msg, err := s.mgr.SendText(ctx, req.Peer, req.Text, req.ReplyTo, req.Silent, req.Entities, req.Effect)
	if err != nil {
		// A send Telegram will not take for a while answers with the wait as a
		// number the page can count down. Words alone leave the next press to
		// fail the same way, which is what slow mode looked like.
		if seconds, scope, ok := sendWait(err); ok {
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"error":       err.Error(),
				"retry_after": seconds,
				// The scope is what the page keys the wait on: a slow mode
				// belongs to one chat, a flood wait to the account.
				"wait_scope": scope,
			})
			return
		}
		if errors.Is(err, tg.ErrMessageTooLong) || errors.Is(err, tg.ErrMessageEmpty) || errors.Is(err, tg.ErrEntityInvalid) || errors.Is(err, tg.ErrEffectInvalid) {
			fail(w, http.StatusBadRequest, err)
			return
		}
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": msg})
}

// sendWait answers whether Telegram refused a send for a while, and for how
// long. Three shapes reach here and only the first was handled before: the
// manager's own WaitError, the client's raw flood wait, and slow mode - which
// the pinned client reports as SLOWMODE_WAIT with the seconds in the argument,
// not as a flood wait at all. All three mean the same thing to the person
// waiting, so all three answer the same way, with the scope saying which one.
func sendWait(err error) (int64, string, bool) {
	ceil := func(d time.Duration) int64 {
		seconds := int64(d / time.Second)
		if d%time.Second != 0 {
			seconds++
		}
		return seconds
	}
	var wait *tg.WaitError
	if errors.As(err, &wait) && wait.D > 0 {
		return ceil(wait.D), "account", true
	}
	var rpc *tgerr.Error
	if errors.As(err, &rpc) && rpc != nil {
		if strings.HasPrefix(rpc.Type, "SLOWMODE_WAIT") && rpc.Argument > 0 {
			return int64(rpc.Argument), "peer", true
		}
	}
	if d, ok := tgerr.AsFloodWait(err); ok && d > 0 {
		return ceil(d), "account", true
	}
	return 0, "", false
}

func (s *Server) handleRead(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer  string `json:"peer"`
		MaxID int    `json:"max_id"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(req.Peer) || req.MaxID <= 0 || req.MaxID > 1<<31-1 {
		fail(w, http.StatusBadRequest, errors.New("Select a chat and a valid Telegram message to mark as read."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.mgr.MarkRead(ctx, req.Peer, req.MaxID); err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrReadOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleReadPartial records provisional viewport progress below the chat's
// newest message and asks Telegram for the authoritative partial read: opening
// an unread chat lands the reader on the first unread message, the chat stays
// unread, and only Telegram's own read update may clear or recount the badge.
func (s *Server) handleReadPartial(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer  string `json:"peer"`
		MaxID int    `json:"max_id"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF ||
		!validDialogActionPeer(req.Peer) || req.MaxID <= 0 || req.MaxID > 1<<31-1 {
		fail(w, http.StatusBadRequest, errors.New("Select a chat and a valid Telegram message to mark as read."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.mgr.PartialMarkRead(ctx, req.Peer, req.MaxID); err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrReadOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer string `json:"peer"`
		IDs  []int  `json:"ids"`
		// Revoke deletes for everyone. Without it the message is only removed
		// from this account's side, which Telegram allows for its own messages.
		Revoke *bool `json:"revoke"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if len(req.IDs) == 0 {
		fail(w, http.StatusBadRequest, errors.New("no message ids"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	revoke := true
	if req.Revoke != nil {
		revoke = *req.Revoke
	}
	if err := s.mgr.DeleteMessages(ctx, req.Peer, req.IDs, revoke); err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handlePin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer string `json:"peer"`
		ID   int    `json:"id"`
		// Pin false unpins. The field is explicit rather than inferred from the
		// message, because unpinning is the same call with the same id.
		Pin *bool `json:"pin"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || !validDialogActionPeer(req.Peer) ||
		req.ID <= 0 || req.ID > 1<<31-1 || req.Pin == nil || dec.Decode(new(any)) != io.EOF {
		fail(w, http.StatusBadRequest, errors.New("That pin request was not valid."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.mgr.PinMessage(ctx, req.Peer, req.ID, *req.Pin); err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleHideMessage hides one message on this device, or puts it back.
//
// Nothing leaves the machine. Telegram has no per-device hide: the nearest call
// is a delete for this account, which would take the message off every device
// and tell the other side in a private chat. The core keeps the row and marks
// it, and the interface decides what to draw.
func (s *Server) handleHideMessage(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer string `json:"peer"`
		ID   int    `json:"id"`
		// Hidden false puts the message back. Explicit rather than inferred,
		// because unhiding is the same call the other way.
		Hidden *bool `json:"hidden"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || !validDialogActionPeer(req.Peer) ||
		req.ID <= 0 || req.ID > 1<<31-1 || req.Hidden == nil || dec.Decode(new(any)) != io.EOF {
		fail(w, http.StatusBadRequest, errors.New("That hide request was not valid."))
		return
	}
	found, err := s.st.HideMessage(req.Peer, req.ID, *req.Hidden)
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	if !found {
		fail(w, http.StatusNotFound, errors.New("That message is not in this device's cache."))
		return
	}
	count, err := s.st.HiddenCount(req.Peer)
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "hidden_count": count})
}

func (s *Server) handleBotButton(w http.ResponseWriter, r *http.Request) {
	var req tg.InlineButtonPress
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || req.Peer == "" || req.MsgID <= 0 || req.Row < 0 || req.Col < 0 || len(req.Proof) != 64 {
		fail(w, http.StatusBadRequest, errors.New("That bot button request was not valid."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	text, alert, err := s.mgr.PressInlineButton(ctx, req)
	if err != nil {
		code := http.StatusBadGateway
		if errors.Is(err, tg.ErrStaleInlineButton) {
			code = http.StatusConflict
		}
		fail(w, code, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": text, "alert": alert})
}

// docID reads a custom emoji document id written either as a string, which is
// what the page sends because a 64-bit id does not survive a JS number, or as a
// bare number from a page that was cached before that.
type docID int64

func (d *docID) UnmarshalJSON(b []byte) error {
	text := strings.Trim(strings.TrimSpace(string(b)), `"`)
	if text == "" || text == "null" {
		*d = 0
		return nil
	}
	n, err := strconv.ParseInt(text, 10, 64)
	if err != nil {
		return errors.New("doc_id is not a number")
	}
	*d = docID(n)
	return nil
}

// handleReact adds or removes this account's reaction to one message.
func (s *Server) handleReact(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer  string `json:"peer"`
		MsgID int    `json:"msg_id"`
		Emoji string `json:"emoji"`
		// DocID is a custom emoji reaction. It needs Telegram Premium, and the
		// core refuses it rather than the page being trusted to.
		DocID docID `json:"doc_id"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if req.Peer == "" || req.MsgID == 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and msg_id are required"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.mgr.SendReaction(ctx, req.Peer, req.MsgID, req.Emoji, int64(req.DocID)); err != nil {
		code := http.StatusBadGateway
		if errors.Is(err, tg.ErrPremiumOnly) {
			code = http.StatusForbidden
		}
		fail(w, code, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func messageActionFailure(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	switch {
	case errors.Is(err, tg.ErrMessageActionOffline):
		status = http.StatusServiceUnavailable
	case errors.Is(err, tg.ErrMessageActionStale):
		status = http.StatusConflict
	}
	fail(w, status, err)
}

// handleVote casts or retracts one answer. The page sends the option tokens the
// core handed it, never an index: Telegram identifies an answer by those bytes.
func (s *Server) handleVote(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer  string `json:"peer"`
		MsgID int    `json:"msg_id"`
		// A pointer, so a body that never mentions options is refused: a missing
		// field must not read as an empty list, which would retract a vote.
		Options *[]string `json:"options"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if req.Peer == "" || req.MsgID == 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and msg_id are required"))
		return
	}
	if req.Options == nil {
		fail(w, http.StatusBadRequest, errors.New("options is required; send an empty list to retract"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if err := s.mgr.VotePoll(ctx, req.Peer, req.MsgID, *req.Options); err != nil {
		switch {
		case errors.Is(err, tg.ErrPollClosed):
			fail(w, http.StatusConflict, err)
		case errors.Is(err, tg.ErrPollVoteRejected), errors.Is(err, tg.ErrPollUnsupported):
			fail(w, http.StatusForbidden, err)
		case errors.Is(err, tg.ErrMessageActionStale):
			fail(w, http.StatusConflict, err)
		default:
			messageActionFailure(w, err)
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleEdit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer     string          `json:"peer"`
		ID       int             `json:"id"`
		Text     string          `json:"text"`
		Entities []tg.TextEntity `json:"entities"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	// Empty text is not refused here: on a message that carries media it means
	// "remove the caption", which is a real edit, and only the manager can tell
	// whether this message has media to keep. A blank edit of a message with no
	// media comes back as ErrMessageEmpty below, with its own sentence.
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF || !validDialogActionPeer(req.Peer) || req.ID <= 0 || req.ID > 1<<31-1 {
		fail(w, http.StatusBadRequest, errors.New("Select a valid message and enter your changes."))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if strings.TrimSpace(req.Text) != "" {
		if err := tg.ValidMessageText(req.Text); err != nil {
			fail(w, http.StatusBadRequest, err)
			return
		}
	}
	msg, err := s.mgr.EditMessage(ctx, req.Peer, req.ID, req.Text, req.Entities)
	if err != nil {
		if errors.Is(err, tg.ErrEntityInvalid) {
			fail(w, http.StatusBadRequest, err)
			return
		}
		if errors.Is(err, tg.ErrMessageEmpty) {
			fail(w, http.StatusBadRequest, errors.New("A message with no media has nothing left once its text is removed."))
			return
		}
		messageActionFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": msg})
}

func (s *Server) handleForward(w http.ResponseWriter, r *http.Request) {
	var req struct {
		tg.ForwardOptions
		From string `json:"from"`
		To   string `json:"to"`
		IDs  []int  `json:"ids"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF || !validDialogActionPeer(req.From) || !validDialogActionPeer(req.To) || !req.Valid() || req.From == req.To || len(req.IDs) == 0 || len(req.IDs) > 100 {
		fail(w, http.StatusBadRequest, errors.New("Select up to 100 messages and another chat to forward them to."))
		return
	}
	seen := map[int]bool{}
	for _, id := range req.IDs {
		if id <= 0 || id > 1<<31-1 || seen[id] {
			fail(w, http.StatusBadRequest, errors.New("Select valid messages to forward."))
			return
		}
		seen[id] = true
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	// A protected message may be read but not passed on, and this is the round
	// trip the page already makes, so the refusal belongs here rather than in a
	// hidden button. Only a definite "protected" refuses: an unknown must not
	// turn his existing history into something he cannot forward, and Telegram
	// is the last word either way.
	if s.protection != nil {
		for _, id := range req.IDs {
			// No revision is claimed here: forwarding hands the message ids to
			// Telegram, which is the authority on what those ids are now, so a
			// stale answer can only mislead this refusal and never the send.
			state, err := s.protection.ProtectionOf(ctx, req.From, id, "")
			if err != nil {
				continue
			}
			if state == store.ProtectionProtected {
				fail(w, http.StatusForbidden, errors.New("One of these messages is protected and cannot be forwarded."))
				return
			}
		}
	}
	msgs, err := s.mgr.ForwardMessages(ctx, req.From, req.To, req.IDs, req.ForwardOptions)
	if err != nil {
		messageActionFailure(w, err)
		return
	}
	if req.ScheduleDate != 0 {
		writeJSON(w, http.StatusOK, map[string]any{"scheduled": len(req.IDs), "to": req.To, "schedule_date": req.ScheduleDate})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs})
}

func (s *Server) handleTyping(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer string `json:"peer"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := s.mgr.SendTyping(ctx, req.Peer); err != nil {
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// maxUploadBytes is the largest file Uno will hand to Telegram in one request.
// The shell's pipe carries an upload base64 inside a single line, so this also
// sizes the interface's own refusal: it says the same number before reading the
// file, instead of letting the core drop the request.
const maxUploadBytes = tg.SingleRequestUploadLimit

// maxUploadB64 is that ceiling as base64, plus room for the JSON around it.
const maxUploadB64 = maxUploadBytes/3*4 + 4096

func tooLargeError() error {
	return fmt.Errorf("that file is too large to send, Uno sends up to %d MB at a time", maxUploadBytes>>20)
}

func failUpload(w http.ResponseWriter, err error) {
	var wait *tg.WaitError
	switch {
	case errors.Is(err, tg.ErrUploadNotSubmitted) && errors.As(err, &wait):
		seconds := int((wait.D + time.Second - 1) / time.Second)
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error": "Telegram asks you to wait before uploading again.", "code": "upload_wait",
			"not_sent": true, "retry_after": max(seconds, 1),
		})
	case errors.Is(err, tg.ErrUploadOffline):
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": err.Error(), "code": "upload_offline", "not_sent": true,
		})
	case errors.Is(err, tg.ErrUploadNotSubmitted):
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error": "Uno couldn’t finish uploading this file. It wasn’t sent to the chat.",
			"code":  "upload_not_submitted", "not_sent": true,
		})
	default:
		// A failed final RPC may still have reached Telegram. Do not imply
		// non-delivery or make it look safe to retry automatically.
		fail(w, http.StatusBadGateway, err)
	}
}

// voiceWaveform reads the envelope a recording measured into the form Telegram
// uses: one byte per slice, each 0..31. A field that is not that shape is an
// error rather than something to clamp, because a wave drawn from a malformed
// envelope would be a shape nothing measured. An absent field is not an error:
// the note simply has no envelope and the page draws nothing.
func voiceWaveform(field string) ([]byte, error) {
	if strings.TrimSpace(field) == "" {
		return nil, nil
	}
	raw, err := base64.StdEncoding.DecodeString(field)
	if err != nil {
		return nil, errors.New("the waveform is not base64")
	}
	if len(raw) == 0 || len(raw) > 128 {
		return nil, errors.New("the waveform has the wrong length")
	}
	for _, slice := range raw {
		if slice > 31 {
			return nil, errors.New("a waveform slice is above 31")
		}
	}
	return raw, nil
}

// uploadSender is the send side of an upload and the account it belongs to. It
// is an interface at the narrowest point - the call the route makes - so the
// two HTTP entry points can be driven by a fake. The choice of call, the peer,
// the caption and the measured numbers are what the page depends on, and a
// route that dropped one of them would otherwise pass every test around it.
type uploadSender interface {
	SendAudio(ctx context.Context, peerKey, path, name, mime, caption string, duration int, silent bool, waveform []byte) (store.Message, error)
	SendVideo(ctx context.Context, peerKey, path, name, mime, caption string, duration, width, height int, silent bool) (store.Message, error)
	SendFile(ctx context.Context, peerKey, path, name, mime, caption string, silent bool) (store.Message, error)
	SupportGeneration() uint64
	RecordSupport(generation uint64, op diag.SupportOperation, peer string, bytes int64, elapsed time.Duration, err error)
}

// uploadPlan is which manager call an upload makes, and with which measured
// numbers. It is a plain value so the choice can be tested without a Telegram
// client: the part of this route that changed for the video fix is exactly this
// choice, and a video routed to the plain-file call is the bug it fixes.
type uploadPlan struct {
	kind     string
	duration int
	width    int
	height   int
}

// planUpload decides which call an upload makes. Audio stays audio, a container
// Telegram plays inline becomes a video with the numbers the composer measured,
// and everything else stays a plain file - including a video mime whose numbers
// did not survive, which the uploader then sends as a file rather than as
// whatever Telegram guesses from the mime type.
func planUpload(mime string, audio bool, duration, width, height int) uploadPlan {
	if audio && strings.HasPrefix(strings.ToLower(mime), "audio/") {
		return uploadPlan{kind: "audio", duration: duration}
	}
	if tg.VideoMime(mime) {
		return uploadPlan{kind: "video", duration: duration, width: width, height: height}
	}
	return uploadPlan{kind: "file"}
}

// measuredSide keeps one side of a video only when it is a number the uploader
// can lay a picture out with. Anything else is absent rather than passed on: a
// negative or absurd size is not a measurement, and sending it would draw a
// picture nobody measured.
func measuredSide(value int) int {
	if value <= 0 || value > tg.MaxVideoSide {
		return 0
	}
	return value
}

func (s *Server) handleUpload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes+(1<<20))
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	peer := r.FormValue("peer")
	caption := r.FormValue("caption")
	audio := r.FormValue("audio") == "1"
	duration, _ := strconv.Atoi(r.FormValue("duration"))
	// The composer measures a video's pixel size and duration from the file it
	// is about to send, so Telegram can lay the message out. Absent numbers stay
	// absent: the uploader reads them from the file rather than sending a zero.
	width, _ := strconv.Atoi(r.FormValue("width"))
	height, _ := strconv.Atoi(r.FormValue("height"))
	// The recording's envelope, in the same one-byte-per-slice form Telegram
	// uses. Refused rather than clamped when it is not that shape: a wave drawn
	// from a malformed envelope would be a shape nothing measured.
	waveform, err := voiceWaveform(r.FormValue("waveform"))
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	silent := r.FormValue("silent") == "1"
	file, header, err := r.FormFile("file")
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	defer file.Close()

	tmpDir := filepath.Join(s.dir, "tmp")
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	tmp, err := os.CreateTemp(tmpDir, "upload-*")
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	defer os.Remove(tmp.Name())
	if _, err := io.Copy(tmp, file); err != nil {
		tmp.Close()
		fail(w, http.StatusInternalServerError, err)
		return
	}
	tmp.Close()

	ctx, cancel := context.WithTimeout(r.Context(), 300*time.Second)
	defer cancel()
	started, generation := time.Now(), s.uploads.SupportGeneration()
	mime := mimeOf(header)
	plan := planUpload(mime, audio, duration, measuredSide(width), measuredSide(height))
	var msg store.Message
	switch plan.kind {
	case "audio":
		msg, err = s.uploads.SendAudio(ctx, peer, tmp.Name(), header.Filename, mime, caption, plan.duration, silent, waveform)
	case "video":
		msg, err = s.uploads.SendVideo(ctx, peer, tmp.Name(), header.Filename, mime, caption, plan.duration, plan.width, plan.height, silent)
	default:
		msg, err = s.uploads.SendFile(ctx, peer, tmp.Name(), header.Filename, mime, caption, silent)
	}
	s.uploads.RecordSupport(generation, diag.SupportUpload, peer, header.Size, time.Since(started), err)
	if err != nil {
		s.recordUploadFailure(r, peer, header.Size, mimeOf(header), err)
		failUpload(w, err)
		return
	}
	diag.Clear(diag.OpUpload)
	writeJSON(w, http.StatusOK, map[string]any{"message": msg})
}

// handleUploadBase64 is the same upload for the shell's pipe, which carries
// JSON rather than multipart.
func (s *Server) handleUploadBase64(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer     string `json:"peer"`
		Caption  string `json:"caption"`
		Filename string `json:"filename"`
		Mime     string `json:"mime"`
		DataB64  string `json:"data_b64"`
		Audio    bool   `json:"audio"`
		Duration int    `json:"duration"`
		Width    int    `json:"width"`
		Height   int    `json:"height"`
		Silent   bool   `json:"silent"`
		Waveform []byte `json:"waveform"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if req.DataB64 == "" {
		fail(w, http.StatusBadRequest, errors.New("no file data"))
		return
	}
	if int64(len(req.DataB64)) > maxUploadB64 {
		fail(w, http.StatusRequestEntityTooLarge, tooLargeError())
		return
	}
	raw, err := base64.StdEncoding.DecodeString(req.DataB64)
	if err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	tmpDir := filepath.Join(s.dir, "tmp")
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	tmp, err := os.CreateTemp(tmpDir, "upload-*")
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(raw); err != nil {
		tmp.Close()
		fail(w, http.StatusInternalServerError, err)
		return
	}
	tmp.Close()
	name := req.Filename
	if name == "" {
		name = "file"
	}
	mime := req.Mime
	if mime == "" {
		mime = "application/octet-stream"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 300*time.Second)
	defer cancel()
	started, generation := time.Now(), s.uploads.SupportGeneration()
	var msg store.Message
	plan := planUpload(mime, req.Audio, req.Duration, measuredSide(req.Width), measuredSide(req.Height))
	switch plan.kind {
	case "audio":
		msg, err = s.uploads.SendAudio(ctx, req.Peer, tmp.Name(), name, mime, req.Caption, plan.duration, req.Silent, req.Waveform)
	case "video":
		msg, err = s.uploads.SendVideo(ctx, req.Peer, tmp.Name(), name, mime, req.Caption, plan.duration, plan.width, plan.height, req.Silent)
	default:
		msg, err = s.uploads.SendFile(ctx, req.Peer, tmp.Name(), name, mime, req.Caption, req.Silent)
	}
	s.uploads.RecordSupport(generation, diag.SupportUpload, req.Peer, int64(len(raw)), time.Since(started), err)
	if err != nil {
		s.recordUploadFailure(r, req.Peer, int64(len(raw)), mime, err)
		failUpload(w, err)
		return
	}
	diag.Clear(diag.OpUpload)
	writeJSON(w, http.StatusOK, map[string]any{"message": msg})
}

// cutRunes shortens text to at most n characters on a rune boundary, and says
// how many characters were dropped. A paste that shows half an Arabic word
// with no note reads as a rendering fault rather than as a cut sample.
func cutRunes(text string, n int) (string, int) {
	r := []rune(text)
	if len(r) <= n {
		return text, 0
	}
	return string(r[:n]), len(r) - n
}

// recordUploadFailure keeps the last refused upload with the facts that tell
// "the file was refused" apart from "the connection went away": which peer,
// how big, what type, which attempt, and what the server said. It stays until
// an upload succeeds, so one paste after a failure still carries it.
func (s *Server) recordUploadFailure(r *http.Request, peer string, size int64, mime string, err error) {
	diag.Fail(diag.Failure{
		Op:        diag.OpUpload,
		Peer:      peer,
		Size:      size,
		Mime:      mime,
		RequestID: uploadRequestID(r),
		Err:       err.Error(),
	})
	diag.Errorf("upload", peer, "refused: %v", err)
}

// uploadRequestID names one upload attempt. A request that already carries an
// id keeps it, so the same attempt can be found in the log; otherwise one is
// minted here.
func uploadRequestID(r *http.Request) string {
	if id := strings.TrimSpace(r.Header.Get("X-Request-Id")); id != "" {
		return id
	}
	return fmt.Sprintf("up-%d", time.Now().UnixNano())
}

func mimeOf(h *multipart.FileHeader) string {
	if h.Header != nil {
		if ct := h.Header.Get("Content-Type"); ct != "" {
			return ct
		}
	}
	return "application/octet-stream"
}

// MediaID is the key a media item is minted under. It names the chat and the
// message, never a path, so a URL built from it cannot reach another file.
func MediaID(peer string, msgID int) string { return fmt.Sprintf("%s|%d", peer, msgID) }

// ParseMediaID splits a minted key back into the chat and message it names.
func ParseMediaID(id string) (string, int, bool) {
	i := strings.LastIndex(id, "|")
	if i <= 0 || i == len(id)-1 {
		return "", 0, false
	}
	msgID, err := strconv.Atoi(id[i+1:])
	if err != nil || msgID == 0 {
		return "", 0, false
	}
	return id[:i], msgID, true
}

// probeClip is the two second clip the build's own playback probe plays. It is
// embedded so the probe needs nothing on disk to prove a video seeks.
//
//go:embed testdata/probe.mp4
var probeClip []byte

// probeEnabled says whether this build was started to check playback.
func probeEnabled() bool { return os.Getenv("UNO_MEDIA_PROBE") == "1" }

// protectionProbeEnabled asks the page to make one protection request at boot
// and has the core write down that it served it. It exists because the page's
// protection call has to cross the shell's bridge to reach the core at all, and
// a request that never arrives leaves nothing in the log.
func protectionProbeEnabled() bool { return os.Getenv("UNO_PROTECTION_PROBE") == "1" }

// IsSyntheticPlaybackProbe identifies the embedded clip and its report route.
// It is never true for a user's media, even when the test flag is enabled.
func IsSyntheticPlaybackProbe(r *http.Request) bool {
	if !probeEnabled() {
		return false
	}
	return (r.Method == http.MethodGet && r.URL.Path == "/api/play" && r.URL.Query().Get("probe") == "1") ||
		(r.Method == http.MethodPost && r.URL.Path == "/api/probe-result")
}

// handlePlay gives the window a URL it can actually play from.
//
// The page cannot play media over uno:// at all: the web view refuses to load
// media from that scheme (Media load rejected by URL safety check). So the core
// makes the file available and mints a one-item token for it on the loopback
// media server, which answers byte ranges and therefore seeks.
func (s *Server) handlePlay(w http.ResponseWriter, r *http.Request) {
	if s.stream == nil {
		fail(w, http.StatusServiceUnavailable, errors.New("playback is not available in this build"))
		return
	}
	if r.URL.Query().Get("probe") == "1" {
		s.handleProbeMedia(w, r)
		return
	}
	peer := r.URL.Query().Get("peer")
	msgID, err := strconv.Atoi(r.URL.Query().Get("id"))
	if peer == "" || err != nil || msgID == 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and id are required"))
		return
	}
	id := MediaID(peer, msgID)
	// Every play carries a token of its own. A close names the play it ends, so
	// a close that arrives after the same video was reopened cannot stop the
	// fetch the new play is reading from.
	play, err := playToken()
	if err != nil {
		fail(w, http.StatusInternalServerError, errors.New("could not prepare a link for that media"))
		return
	}
	// A file that is watched is answered before it is whole: the address, the
	// length and what is already here. The media server reads the rest out of
	// the fetch as it lands, and waits for a byte that has not landed yet
	// instead of reporting the end of the file.
	if streams := s.streamManager(); streams != nil {
		if live, serr := streams.OpenStream(peer, msgID, play); serr == nil {
			s.stream.RegisterGrowing(id, stream.Growing{
				Size:   live.Size(),
				Mime:   live.Mime(),
				ReadAt: live.ReadAt,
			})
			url := s.stream.Mint(id)
			if url == "" {
				fail(w, http.StatusInternalServerError, errors.New("could not prepare a link for that media"))
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"url": url, "mime": live.Mime(), "size": live.Size(),
				"present": live.Present(), "streaming": true, "play": play,
			})
			return
		}
	}
	// A media that cannot be streamed - one that does not say how big it is -
	// is fetched whole, exactly as it always was.
	ctx, cancel := context.WithTimeout(r.Context(), 300*time.Second)
	defer cancel()
	defer s.mgr.AcquireMedia()()
	path, mime, err := s.mgr.MediaFile(ctx, peer, msgID, false)
	if err != nil {
		fail(w, http.StatusNotFound, err)
		return
	}
	var size int64
	if st, serr := os.Stat(path); serr == nil {
		size = st.Size()
	}
	url := s.stream.Mint(id)
	if url == "" {
		fail(w, http.StatusInternalServerError, errors.New("could not prepare a link for that media"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"url": url, "mime": mime, "size": size, "play": play})
}

// handleMediaStop stops the fetch behind a player that has closed.
//
// Playing a video pulls the whole file, so a person who closes the player at ten
// seconds should not be paying for the rest of it. The bytes that already landed
// stay in the cache, so opening the same video again carries on from there. A
// page that dies without saying anything is bounded by the stream's own lifetime
// instead, so a stop that depends on the page is never the only stop.
func (s *Server) handleMediaStop(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Peer  string `json:"peer"`
		MsgID int    `json:"msg_id"`
		Play  string `json:"play"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if body.Peer == "" || body.MsgID <= 0 {
		fail(w, http.StatusBadRequest, errors.New("peer and msg_id are required"))
		return
	}
	streams := s.streamManager()
	if streams == nil {
		writeJSON(w, http.StatusOK, map[string]any{"stopped": false})
		return
	}
	// The play token is what makes this a stop for one play rather than for
	// whatever is under that key now.
	present, stopped := streams.PauseStream(body.Peer, body.MsgID, body.Play)
	writeJSON(w, http.StatusOK, map[string]any{"stopped": stopped, "present": present})
}

// playToken is the identity of one play. Without randomness there is no token,
// and a stop that cannot name its play is not a stop worth having, so the
// caller fails rather than handing out an unnamed play.
func playToken() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// mediaStreamManager is the one call the playback route makes to start a fetch
// that answers before the file is whole, and the one it makes to stop it.
type mediaStreamManager interface {
	OpenStream(peerKey string, msgID int, play string) (*tg.MediaStream, error)
	PauseStream(peerKey string, msgID int, play string) (int64, bool)
}

// streamManager is the fetch this server starts media through.
func (s *Server) streamManager() mediaStreamManager {
	if s.mediaStreams != nil {
		return s.mediaStreams
	}
	if s.mgr != nil {
		return s.mgr
	}
	return nil
}

// handleProbeMedia serves the embedded clip for the build's playback probe. It
// exists only when the process was started with UNO_MEDIA_PROBE=1, so a shipped
// app has no such route.
func (s *Server) handleProbeMedia(w http.ResponseWriter, r *http.Request) {
	if !probeEnabled() {
		fail(w, http.StatusNotFound, errors.New("no such route"))
		return
	}
	path := filepath.Join(s.dir, "probe-clip.mp4")
	if err := os.WriteFile(path, probeClip, 0o600); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	s.stream.RegisterFixture("probe", path, "video/mp4")
	url := s.stream.Mint("probe")
	if url == "" {
		fail(w, http.StatusInternalServerError, errors.New("could not prepare the probe clip"))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"url": url, "mime": "video/mp4", "size": len(probeClip)})
}

// handleProbeResult records what the page's player managed to do. The build
// reads this line out of the core's log, so the check is on playback, not on
// the server compiling.
func (s *Server) handleProbeResult(w http.ResponseWriter, r *http.Request) {
	if !probeEnabled() {
		fail(w, http.StatusNotFound, errors.New("no such route"))
		return
	}
	var body struct {
		Result string `json:"result"`
	}
	if err := decode(r, &body); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	// This one value is logged as it is: it is the build's own playback probe
	// reporting what it did ("seeked to 12.34"), produced by the page's
	// runPlaybackProbe and reachable only with UNO_MEDIA_PROBE=1, and the launch
	// check reads this line to prove a video played and sought. Its length alone
	// would leave that check with nothing to read.
	//
	// If this ever carries a file name, a caption or a peer's text, it stops
	// being an exception and the line goes back to a length.
	log.Printf("media probe: result %s", body.Result)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMedia(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	id, _ := strconv.Atoi(r.URL.Query().Get("id"))
	thumb := r.URL.Query().Get("thumb") == "1"
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	defer s.mgr.AcquireMedia()()
	auto := r.URL.Query().Get("auto") == "1"
	path, mime, err := mediaFor(s.mgr, ctx, peer, id, thumb, "", auto)
	if err != nil {
		fail(w, http.StatusNotFound, err)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, path)
}

// mediaFor asks for one attachment, and says whether the request was one nobody
// made: the auto-download rules only ever refuse the automatic ones.
func mediaFor(mgr *tg.Manager, ctx context.Context, peer string, id int, thumb bool, rev string, auto bool) (string, string, error) {
	if auto {
		return mgr.MediaFileAuto(ctx, peer, id, thumb, rev)
	}
	if rev != "" {
		return mgr.MediaFileRevision(ctx, peer, id, thumb, rev)
	}
	return mgr.MediaFile(ctx, peer, id, thumb)
}

func (s *Server) handleAvatar(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	big := r.URL.Query().Get("big") == "1"
	path, err := s.mgr.AvatarFile(ctx, peer, big)
	if err != nil {
		fail(w, http.StatusNotFound, err)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, path)
}

// handleMediaBase64 serves a photo or file for the shell's pipe, which cannot
// carry raw bytes: the page turns the encoded string back into a picture.
func (s *Server) handleMediaBase64(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	id, _ := strconv.Atoi(r.URL.Query().Get("id"))
	thumb := r.URL.Query().Get("thumb") == "1"
	// rev is the picture the page is showing. When the message now holds a
	// different one, the request fails rather than handing back the old bytes,
	// and the page asks again for the current picture.
	rev := r.URL.Query().Get("rev")
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	defer s.mgr.AcquireMedia()()
	auto := r.URL.Query().Get("auto") == "1"
	path, mime, err := mediaFor(s.mgr, ctx, peer, id, thumb, rev, auto)
	if err != nil {
		diag.LogError(fmt.Sprintf("uno: media for %s/%d failed", peer, id), err)
		fail(w, http.StatusNotFound, err)
		return
	}
	writeFileBase64(w, path, mime)
}

// handleEmoji serves custom emoji documents by id, several at a time. The page
// asks by document id and never sees an access hash or a file reference: those
// stay in the core, the same split the shell uses for its own token.
func (s *Server) handleEmoji(w http.ResponseWriter, r *http.Request) {
	var ids []int64
	for _, part := range strings.Split(r.URL.Query().Get("doc"), ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, err := strconv.ParseInt(part, 10, 64)
		if err != nil || id <= 0 {
			continue
		}
		ids = append(ids, id)
		if len(ids) >= 100 {
			break
		}
	}
	if len(ids) == 0 {
		fail(w, http.StatusBadRequest, errors.New("doc is required"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	// A budget, not a count: an emoji is small, but a hundred WebM ones base64
	// in one JSON body is tens of megabytes. What does not fit is deferred and
	// named in the reply, so the page can ask for it in a later pass instead of
	// treating it as missing.
	const budget = 4 << 20
	out := make(map[string]any, len(ids))
	deferred := make([]string, 0)
	total := 0
	for _, id := range ids {
		key := strconv.FormatInt(id, 10)
		if total >= budget {
			deferred = append(deferred, key)
			continue
		}
		path, mime, err := s.mgr.CustomEmojiFile(ctx, id)
		if err != nil {
			out[key] = map[string]any{"error": err.Error()}
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			out[key] = map[string]any{"error": err.Error()}
			continue
		}
		if total+len(raw) > budget && total > 0 {
			deferred = append(deferred, key)
			continue
		}
		total += len(raw)
		out[key] = map[string]any{"mime": mime, "size": len(raw), "data": base64.StdEncoding.EncodeToString(raw)}
	}
	writeJSON(w, http.StatusOK, map[string]any{"emoji": out, "deferred": deferred})
}

// handleAvatarBase64 is the same for a profile photo.
func (s *Server) handleAvatarBase64(w http.ResponseWriter, r *http.Request) {
	peer := r.URL.Query().Get("peer")
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	big := r.URL.Query().Get("big") == "1"
	path, err := s.mgr.AvatarFile(ctx, peer, big)
	if err != nil {
		if errors.Is(err, tg.ErrNoProfilePhoto) {
			fail(w, http.StatusNotFound, err)
		} else {
			diag.LogError(fmt.Sprintf("uno: avatar for %s failed", peer), err)
			fail(w, http.StatusServiceUnavailable, errors.New("profile photo temporarily unavailable"))
		}
		return
	}
	writeFileBase64(w, path, "image/jpeg")
}

func writeFileBase64(w http.ResponseWriter, path, mime string) {
	raw, err := os.ReadFile(path)
	if err != nil {
		fail(w, http.StatusNotFound, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mime": mime,
		"size": len(raw),
		"data": base64.StdEncoding.EncodeToString(raw),
	})
}

// Stickers in the composer: the packs, one pack's documents, their pictures,
// and the send. The page names a pack and a document by id and never holds an
// access hash or a file reference, the same split custom emoji use.
func (s *Server) handleStickerPacks(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	packs, err := s.mgr.StickerPacks(ctx)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrUploadOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"packs": packs})
}

// The picker transports Telegram IDs as canonical decimal strings. A JSON
// number may have lost precision before the request reaches the server.
func stickerID(raw string) (int64, bool) {
	id, err := strconv.ParseInt(raw, 10, 64)
	return id, err == nil && id > 0 && strconv.FormatInt(id, 10) == raw
}

func (s *Server) handleStickerCollection(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action string `json:"action"`
		Doc    string `json:"doc"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	id, valid := stickerID(req.Doc)
	switch req.Action {
	case "clear-recent":
		valid = req.Doc == ""
	case "favorite", "unfavorite", "remove-gif":
	default:
		valid = false
	}
	if !valid {
		fail(w, http.StatusBadRequest, errors.New("invalid collection action"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if err := s.mgr.ChangePickerCollection(ctx, req.Action, id); err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrStickerNotLoaded) {
			status = http.StatusConflict
		}
		if errors.Is(err, tg.ErrUploadOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleStickerSet(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	set, ok := stickerID(q.Get("set"))
	collection, known := map[string]int64{"recent": tg.RecentStickers, "favorites": tg.FavoriteStickers, "gifs": tg.SavedGIFs}[q.Get("collection")]
	if (q.Has("collection") && (!known || q.Has("set") || len(q["collection"]) != 1)) || (!known && (!ok || len(q["set"]) != 1)) {
		fail(w, http.StatusBadRequest, errors.New("a sticker pack is required"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	var stickers []tg.MediaInfo
	var err error
	if known {
		stickers, err = s.mgr.PickerCollection(ctx, collection)
	} else {
		stickers, err = s.mgr.Stickers(ctx, set)
	}
	writeStickerResults(w, stickers, err)
}

func (s *Server) handleStickerSearch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Query string `json:"query"`
		Emoji string `json:"emoji"`
		Lang  string `json:"lang"`
	}
	if decode(r, &req) != nil || (strings.TrimSpace(req.Query) == "" && strings.TrimSpace(req.Emoji) == "") || len(req.Query)+len(req.Emoji) > 512 || (req.Lang != "en" && req.Lang != "ar") {
		fail(w, http.StatusBadRequest, errors.New("invalid sticker search"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	stickers, err := s.mgr.SearchStickers(ctx, req.Query, req.Emoji, req.Lang)
	writeStickerResults(w, stickers, err)
}

func writeStickerResults(w http.ResponseWriter, stickers []tg.MediaInfo, err error) {
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, tg.ErrUploadOffline) {
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	// The page gets what it draws a cell with and nothing that identifies the
	// account's document to anyone else.
	out := make([]map[string]any, 0, len(stickers))
	for _, info := range stickers {
		out = append(out, map[string]any{
			"doc":  strconv.FormatInt(info.DocID, 10),
			"w":    info.W,
			"h":    info.H,
			"mime": info.Mime,
			"alt":  info.Alt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"stickers": out})
}

// handleSticker serves sticker pictures by document id, several at a time, the
// way handleEmoji serves custom emoji: the pipe carries JSON, so the bytes are
// encoded, and what does not fit the budget is named so the page can ask again
// rather than drawing a cell that never arrives.
func (s *Server) handleSticker(w http.ResponseWriter, r *http.Request) {
	var ids []int64
	for _, part := range strings.SplitN(r.URL.Query().Get("doc"), ",", 61) {
		id, ok := stickerID(part)
		if !ok || len(ids) >= 60 {
			fail(w, http.StatusBadRequest, errors.New("invalid sticker document list"))
			return
		}
		ids = append(ids, id)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	const budget = 4 << 20
	out := make(map[string]any, len(ids))
	deferred := make([]string, 0)
	total := 0
	for _, id := range ids {
		key := strconv.FormatInt(id, 10)
		if total >= budget {
			deferred = append(deferred, key)
			continue
		}
		path, mime, err := s.mgr.StickerPreview(ctx, id)
		if err != nil {
			out[key] = map[string]any{"error": err.Error()}
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			out[key] = map[string]any{"error": err.Error()}
			continue
		}
		if total+len(raw) > budget && total > 0 {
			deferred = append(deferred, key)
			continue
		}
		total += len(raw)
		out[key] = map[string]any{"mime": mime, "size": len(raw), "data": base64.StdEncoding.EncodeToString(raw)}
	}
	writeJSON(w, http.StatusOK, map[string]any{"stickers": out, "deferred": deferred})
}

func (s *Server) handleSendSticker(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Peer   string `json:"peer"`
		Doc    string `json:"doc"`
		Silent bool   `json:"silent"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	doc, ok := stickerID(req.Doc)
	if !ok {
		fail(w, http.StatusBadRequest, errors.New("no sticker was chosen"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	msg, err := s.mgr.SendSticker(ctx, req.Peer, doc, req.Silent)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, tg.ErrStickerNotLoaded):
			status = http.StatusConflict
		case errors.Is(err, tg.ErrUploadOffline):
			status = http.StatusServiceUnavailable
		}
		fail(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": msg})
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"hits": []store.SearchHit{}})
		return
	}
	search := s.search
	if search == nil {
		search = s.st.SearchPeer
	}
	hits, err := search(q, r.URL.Query().Get("peer"), 40)
	if err != nil {
		// Reading the local store failing is this server's own problem, not a
		// malformed request. Answering 400 said the query was wrong, which is
		// what stopped the page telling a retry from a bad search - and it left
		// the failure unrecorded, since only a server fault goes to diag.
		//
		// The sentence that leaves the process is fixed, and the store's own
		// error stays in diag: a store error can name a table, a column or a
		// path, and the page shows nothing of it anyway, so sending it would be
		// an internal detail leaving for a fault the reader cannot act on.
		diag.LogError("uno: could not search the local store", err)
		fail(w, http.StatusInternalServerError, errCacheSearchFailed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hits": hits})
}

// handlePublicSearch answers the public group of the search: Telegram's
// directory, matched by name and username. It has its own route so that typing
// in the local search can never reach Telegram by accident, and it never joins
// anything - opening a result goes through the link flow, which previews.
func (s *Server) handlePublicSearch(w http.ResponseWriter, r *http.Request) {
	servePublicSearch(w, r, s.mgr.SearchPublic)
}

func servePublicSearch(w http.ResponseWriter, r *http.Request, search func(context.Context, string) (tg.PublicSearch, error)) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, tg.PublicSearch{})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	result, err := search(ctx, q)
	if err != nil && tg.PublicSearchRetryable(firstCode(err)) && ctx.Err() == nil {
		// Telegram's own network failed between data centres. That class
		// usually answers the second time, and it is the only class worth a
		// second attempt: a refusal, a flood wait or an offline session does
		// not improve by asking again, and asking again during a flood makes
		// the wait longer.
		select {
		case <-time.After(400 * time.Millisecond):
		case <-ctx.Done():
		}
		result, err = search(ctx, q)
	}
	if err != nil {
		code, detail := tg.PublicSearchFailure(err)
		if ctx.Err() != nil {
			code, detail = tg.SearchTimeout, ""
		}
		// Diagnostics display this log unchanged, so it carries the stable
		// category plus the two facts that separate a malformed query from a
		// refused one: how long it was and whether it looked like a username.
		// Not the words. The raw error is the one field that can echo a
		// parameter back, so it is written only when the log level is already
		// debug, which is a deliberate act by the person whose log it is.
		queryLen, usernameLike := len([]rune(q)), strings.HasPrefix(strings.TrimSpace(q), "@")
		if diag.Enabled(diag.LevelDebug) {
			log.Printf("uno: public directory search failed: query_len=%d username_like=%t code=%s detail=%q err=%v",
				queryLen, usernameLike, code, detail, err)
		} else {
			log.Printf("uno: public directory search failed: query_len=%d username_like=%t code=%s detail=%q",
				queryLen, usernameLike, code, detail)
		}
		if code == tg.SearchFlood {
			response := map[string]any{"code": code}
			d, _ := tgerr.AsFloodWait(err)
			var wait *tg.WaitError
			if errors.As(err, &wait) && wait.D > 0 {
				d = wait.D
			}
			if d > 0 {
				seconds := int64(d / time.Second)
				if d%time.Second != 0 {
					seconds++
				}
				response["retry_after"] = seconds
			}
			writeJSON(w, http.StatusTooManyRequests, response)
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"code": code, "detail": detail})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// firstCode is the state a failed directory search ended in, before the retry
// decides whether a second attempt is worth making.
func firstCode(err error) string {
	code, _ := tg.PublicSearchFailure(err)
	return code
}

// everywhereSearchManager is the search that asks Telegram for messages across
// the account's chats. A field rather than a direct call on mgr, so the route's
// status contract can be driven by a fake.
type everywhereSearchManager interface {
	SearchEverywhere(ctx context.Context, query string) (tg.GlobalSearch, error)
}

// handleEverywhereSearch answers the third group of the search: Telegram's own
// index of the messages in this account's chats, groups and channels. It has
// its own route for the same reason the directory does - typing in the local
// search must never reach Telegram by accident - and it is the only route that
// can spend the search rate limit, so a flood wait is answered as one.
func (s *Server) handleEverywhereSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, tg.GlobalSearch{Query: q, Hits: []store.SearchHit{}})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	result, err := s.everywhere.SearchEverywhere(ctx, q)
	if err != nil {
		// The wait is a status the page acts on: it counts down and stops
		// firing queries, which is the only thing that lets the wait expire.
		var wait *tg.WaitError
		if errors.As(err, &wait) {
			fail(w, http.StatusTooManyRequests, err)
			return
		}
		// A code, not the error's words: humanError passes a transport error
		// through, and its text can carry a deadline or a data centre address.
		code := "search_failed"
		switch {
		case ctx.Err() != nil, errors.Is(err, context.DeadlineExceeded):
			code = "search_timeout"
		case errors.Is(err, tg.ErrPublicSearchOffline):
			code = "search_offline"
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"code": code})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		fail(w, http.StatusInternalServerError, errors.New("streaming unsupported"))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	// The stream's own content type has to reach the wire before anything is
	// written. writeJSON sets application/json and Cache-Control: no-store, so
	// sending the opening state through it replaced both headers and handed the
	// browser a JSON document where it had asked for a stream: EventSource
	// closes on a wrong content type and the page never hears an event again.
	w.WriteHeader(http.StatusOK)

	ch, cancel := s.hub.Subscribe()
	defer cancel()

	// The opening state is an event like any other, in the frame the page reads:
	// its data is the payload, not the envelope the hub carries internally.
	if raw, err := json.Marshal(s.mgr.Status()); err == nil {
		fmt.Fprintf(w, "event: state\ndata: %s\n\n", raw)
		flusher.Flush()
	}

	ping := time.NewTicker(20 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case ev, ok := <-ch:
			if !ok {
				return
			}
			// The page parses the frame's data as the event's payload and hands
			// it to its handler, so the envelope stays here: sending it would put
			// a type and a data field in front of every payload.
			raw, err := json.Marshal(ev.Data)
			if err != nil {
				continue
			}
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, raw)
			flusher.Flush()
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

// handleGhostGet reports the three ghost-mode switches. All are off until the
// person turns them on.
func (s *Server) handleGhostGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.Ghost())
}

func (s *Server) handleGhostSet(w http.ResponseWriter, r *http.Request) {
	var req tg.GhostSettings
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := s.mgr.SetGhost(ctx, req); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Ghost())
}

// handleClientIdentityGet reports what Telegram is told about the app that
// connected. Off by default: the ordinary install says Uno.
func (s *Server) handleClientIdentityGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.ClientIdentityState())
}

func (s *Server) handleClientIdentitySet(w http.ResponseWriter, r *http.Request) {
	var req tg.ClientIdentity
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if err := s.mgr.SetClientIdentity(req); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.ClientIdentityState())
}

// handleEffects lists the message effects Telegram offers this account. No
// effects is an empty list rather than an error: the page draws the picker
// closed and says so, which is a state, not a failure.
func (s *Server) handleEffects(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	effects, err := s.mgr.Effects(ctx)
	if err != nil {
		if errors.Is(err, tg.ErrNoEffects) {
			writeJSON(w, http.StatusOK, map[string]any{"effects": []tg.MessageEffect{}})
			return
		}
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"effects": effects})
}

// handleAutoDownloadGet reports what Uno fetches without being asked.
func (s *Server) handleAutoDownloadGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.AutoDownload())
}

func (s *Server) handleAutoDownloadSet(w http.ResponseWriter, r *http.Request) {
	var req tg.AutoDownloadRules
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if err := s.mgr.SetAutoDownload(req); err != nil {
		if errors.Is(err, tg.ErrAutoDownloadInvalid) {
			fail(w, http.StatusBadRequest, err)
			return
		}
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.AutoDownload())
}

// handleProxyGet reports the stored proxy. The page is served over the core's
// own pipe, not a port, so the password is returned to the one window that can
// already read it; it is kept out of the event stream and out of every log.
func (s *Server) handleProxyGet(w http.ResponseWriter, r *http.Request) {
	p, err := s.mgr.Proxy()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) handleProxySet(w http.ResponseWriter, r *http.Request) {
	var req tg.ProxySettings
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	if err := s.mgr.SetProxy(req); err != nil {
		if errors.Is(err, tg.ErrProxyInvalid) {
			fail(w, http.StatusBadRequest, err)
			return
		}
		fail(w, http.StatusInternalServerError, err)
		return
	}
	p, err := s.mgr.Proxy()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// handleProxyTest dials what was typed, before it is saved: a person checking an
// address should not have to commit to it first. It reports that the address
// answered and nothing more.
func (s *Server) handleProxyTest(w http.ResponseWriter, r *http.Request) {
	var req tg.ProxySettings
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	req.Enabled = true
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	if err := tg.ProxyReachable(ctx, req); err != nil {
		if errors.Is(err, tg.ErrProxyInvalid) {
			fail(w, http.StatusBadRequest, err)
			return
		}
		fail(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleKeepGet reports the two keep switches: keeping deleted messages and
// keeping the text of edits. Both are off until chosen.
func (s *Server) handleKeepGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.Keep())
}

func (s *Server) handleKeepSet(w http.ResponseWriter, r *http.Request) {
	var req tg.KeepSettings
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := s.mgr.SetKeep(ctx, req); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Keep())
}

// handlePremiumGet reports the local premium look. It changes nothing on the
// account and is off until it is turned on.
func (s *Server) handlePremiumGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.mgr.Premium())
}

// The media this device fetched, and the one action that removes it. Both answer
// with the same shape, so the panel can paint the result of a clear without a
// second read.
func (s *Server) handleCachedMedia(w http.ResponseWriter, r *http.Request) {
	stats, err := s.mgr.CachedMedia()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (s *Server) handleClearCachedMedia(w http.ResponseWriter, r *http.Request) {
	stats, err := s.mgr.ClearCachedMedia()
	if err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, stats)
}

func (s *Server) handlePremiumSet(w http.ResponseWriter, r *http.Request) {
	var req tg.PremiumSettings
	if err := decode(r, &req); err != nil {
		fail(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := s.mgr.SetPremium(ctx, req); err != nil {
		fail(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.mgr.Premium())
}
