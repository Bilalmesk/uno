package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/gotd/td/telegram/dcs"

	"uno/internal/accountset"
	"uno/internal/config"
	"uno/internal/ipc"
	"uno/internal/server"
	"uno/internal/store"
	"uno/internal/stream"
	"uno/internal/tg"
)

func serveDesktop(root string) error {
	events := tg.NewHub()
	router, err := accountset.New(root, prepareAccount, events)
	if err != nil {
		return fmt.Errorf("open the selected local account: %w", err)
	}
	defer router.Close()
	return ipc.Serve(router, events, os.Stdin, os.Stdout)
}

func prepareAccount(paths accountset.Paths) (accountset.Instance, error) {
	return prepareAccountWithResolver(paths, nil)
}

func prepareAccountWithResolver(paths accountset.Paths, resolver dcs.Resolver) (accountset.Instance, error) {
	// The api_id and api_hash identify the application, not the account, so an
	// account that has never stored its own pair uses the set's. An account that
	// does have one keeps working, and if it disagrees with the set's the set's
	// value wins without the account's copy being deleted.
	cfg, err := config.LoadWithShared(paths.Dir, paths.Root)
	if err != nil {
		return accountset.Instance{}, errors.New("the encrypted settings for that account could not be loaded")
	}
	// The first account to have a pair seeds the set's copy, so a second account
	// added later is never asked for it again.
	if paths.Root != "" && cfg.APIID != 0 && cfg.APIHash != "" {
		if err := config.SeedShared(paths.Root, cfg.APIID, cfg.APIHash); err != nil {
			return accountset.Instance{}, errors.New("the shared Telegram API credentials could not be stored")
		}
	}
	st, err := store.Open(filepath.Join(paths.Dir, "uno.db"))
	if err != nil {
		return accountset.Instance{}, errors.New("the local database for that account could not be opened")
	}
	hub := tg.NewHub()
	mgr := tg.NewWithResolver(paths.Dir, cfg, st, hub, resolver)
	mgr.SetSharedCredentialRoot(paths.Root)
	var blocked atomic.Bool
	mgr.SetAccountStorage(paths.Session, paths.LegacySession, func(id int64) error {
		ok, err := st.ClaimTelegramOwner(id)
		if err != nil {
			blocked.Store(true)
			if errors.Is(err, store.ErrAmbiguousProfile) {
				return err
			}
			return errors.New("Uno could not verify which Telegram account owns this profile")
		}
		if !ok {
			blocked.Store(true)
			return accountset.ErrDifferentAccount
		}
		return nil
	})
	// Mounted once per profile. Closing the old listener on switch invalidates
	// all old URLs and cancels active reads, not just the next token mint.
	var mediaMu sync.Mutex
	var mediaUsers sync.WaitGroup
	mediaRetiring := false
	media, err := stream.NewWithLease(func(ctx context.Context, id string) (string, string, error) {
		mediaMu.Lock()
		if mediaRetiring {
			mediaMu.Unlock()
			return "", "", errors.New("Uno is switching accounts")
		}
		mediaUsers.Add(1)
		mediaMu.Unlock()
		defer mediaUsers.Done()
		if blocked.Load() {
			return "", "", accountset.ErrDifferentAccount
		}
		peer, msgID, ok := server.ParseMediaID(id)
		if !ok {
			return "", "", errors.New("unknown media")
		}
		return mgr.MediaFile(ctx, peer, msgID, false)
	}, mgr.AcquireMedia)
	if err != nil {
		log.Printf("uno: playback is unavailable: %v", err)
	}
	accountServer := server.New(cfg, paths.Dir, st, mgr, hub, media)
	api := accountServer.Handler()
	queueDone := make(chan struct{})
	started := false
	return accountset.Instance{
		Hub: hub,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			path := req.URL.Path
			// Before login, only setup, app metadata and the embedded CI fixture
			// may run. A profile opened with the wrong authorization never
			// gets a chance to access cached data or use account actions.
			allowedWhenBlocked := path == "/api/state" || path == "/api/about"
			allowedWhileConnecting := safeWhileConnecting(path) || localAttachmentCleanup(req) || server.IsSyntheticPlaybackProbe(req)
			if (blocked.Load() && !allowedWhenBlocked) || (!allowedWhileConnecting && mgr.Status().State != tg.StateReady) {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(http.StatusConflict)
				text := "This Telegram account is not connected yet."
				if blocked.Load() {
					text = accountset.ErrDifferentAccount.Error()
				}
				_ = json.NewEncoder(w).Encode(map[string]string{"error": text})
				return
			}
			api.ServeHTTP(w, req)
		}),
		Start: func(ctx context.Context) {
			started = true
			mgr.Start()
			go func() {
				defer close(queueDone)
				tg.NewQueue(mgr).Run(ctx)
			}()
		},
		Invalidate: func() {
			accountServer.CancelStagedUploads()
			mediaMu.Lock()
			mediaRetiring = true
			mediaMu.Unlock()
			if media != nil {
				media.Invalidate()
				_ = media.Close()
			}
		},
		Retire: func() {
			mediaUsers.Wait()
			if started {
				<-queueDone
				mgr.StopForAccount()
			}
		},
		Close: func() { _ = st.Close() },
	}, nil
}

func safeWhileConnecting(path string) bool {
	switch path {
	case "/api/state", "/api/setup", "/api/about", "/api/updates/latest", "/api/updates/current":
		return true
	default:
		return strings.HasPrefix(path, "/api/auth/")
	}
}

// Only a scoped discard capability is allowed to retire locally staged bytes
// while Telegram reconnects. The account router still rejects stale scope,
// and an account blocked for the wrong authorization stays blocked.
func localAttachmentCleanup(req *http.Request) bool {
	return req.Method == http.MethodPost && req.URL.EscapedPath() == "/api/large-upload/cancel" && req.URL.RawQuery == ""
}
