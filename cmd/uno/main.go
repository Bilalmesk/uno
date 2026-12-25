// Command uno runs the Uno desktop client: a local server that speaks MTProto
// to Telegram and serves the UI in your browser.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"uno/internal/config"
	"uno/internal/devguard"
	"uno/internal/diag"
	"uno/internal/server"
	"uno/internal/store"
	"uno/internal/stream"
	"uno/internal/tg"
)

func main() {
	addr := flag.String("addr", "", "listen address for standalone mode, e.g. 127.0.0.1:8787")
	noOpen := flag.Bool("no-open", false, "do not open a browser window")
	ipcMode := flag.Bool("ipc", false, "serve the shell over stdin/stdout instead of a socket")
	logLevel := flag.String("log-level", "", "how much the core writes: error, warn, info or debug (default warn; UNO_LOG_LEVEL does the same)")
	flag.Parse()

	// Errors and warnings by default: a support log needs those, and debug
	// chatter is what pushes a failure out of the window a paste copies.
	wantLevel := *logLevel
	if wantLevel == "" {
		wantLevel = os.Getenv("UNO_LOG_LEVEL")
	}
	lvl, lvlErr := diag.ParseLevel(wantLevel)
	diag.SetLevel(lvl)

	dir, err := config.Dir()
	if err != nil {
		log.Fatalf("uno: cannot find a config directory: %v", err)
	}
	// Keep a log next to the data: when something looks empty or stuck, this is
	// the only record of what the core actually did.
	if logFile, logErr := os.OpenFile(filepath.Join(dir, "uno.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); logErr == nil {
		log.SetOutput(logFile)
	}
	log.Printf("uno: starting, data in %s", dir)
	if lvlErr != nil {
		log.Printf("uno: %v; staying at %s", lvlErr, diag.Current())
	}
	log.Printf("uno: log level is %s", diag.Current())

	// The installed desktop uses one active Telegram profile at a time.
	// Standalone HTTP stays a primary-profile developer convenience.
	if *ipcMode {
		if err := serveDesktop(dir); err != nil {
			log.Fatalf("uno: desktop accounts could not start: %v", err)
		}
		return
	}

	cfg, err := config.Load(dir)
	if err != nil {
		log.Printf("uno: config was unreadable, starting from defaults: %v", err)
	}
	// A listen address passed on the command line belongs to this run only. It
	// used to be saved, so a shell that asked for an ephemeral port left the
	// config pointing at a random port for every later launch.
	if *addr != "" && !*ipcMode {
		cfg.Addr = *addr
	}
	if !*ipcMode {
		if err := cfg.Save(dir); err != nil {
			log.Printf("uno: cannot save config: %v", err)
		}
	}
	// The standalone primary profile can also use a pair saved by desktop
	// setup, without writing that pair back over its profile-local settings.
	sharedID, sharedHash, hasShared, err := config.LoadShared(dir)
	if err != nil {
		log.Print("uno: shared Telegram API credentials were unreadable")
	} else if hasShared {
		cfg.APIID, cfg.APIHash = sharedID, sharedHash
	}

	// Another Uno may still hold the database (an older build left running, or
	// a second launch). Wait for it rather than dying on the lock.
	var st *store.Store
	for attempt := 1; attempt <= 6; attempt++ {
		st, err = store.Open(filepath.Join(dir, "uno.db"))
		if err == nil {
			break
		}
		log.Printf("uno: local store not ready (attempt %d): %v", attempt, err)
		time.Sleep(2 * time.Second)
	}
	if st == nil {
		log.Fatalf("uno: cannot open the local store after retrying: %v", err)
	}
	defer st.Close()

	hub := tg.NewHub()
	mgr := tg.New(dir, cfg, st, hub)
	if hasShared {
		mgr.SetSharedCredentialRoot(dir)
	}
	mgr.Start()
	defer mgr.Stop()

	// The download queue works in the background: it claims one file at a time,
	// fetches it with resume, and records the outcome. It stops with the app.
	downloadCtx, stopDownloads := context.WithCancel(context.Background())
	defer stopDownloads()
	go tg.NewQueue(mgr).Run(downloadCtx)

	// Playback needs a real HTTP origin: the window will not play media over
	// uno:// at all. This listener is loopback-only, on a port the system picks,
	// and every request needs a token minted for one item in this session.
	media, err := stream.NewWithLease(func(ctx context.Context, id string) (string, string, error) {
		peer, msgID, ok := server.ParseMediaID(id)
		if !ok {
			return "", "", fmt.Errorf("unknown media")
		}
		return mgr.MediaFile(ctx, peer, msgID, false)
	}, mgr.AcquireMedia)
	if err != nil {
		log.Printf("uno: playback is unavailable: %v", err)
	} else {
		defer media.Close()
	}

	// A dev server that answers the whole network is not a dev server. The
	// address has to be loopback, and saying so out loud beats binding 0.0.0.0
	// and hoping nobody notices.
	if err := loopbackOnly(cfg.Addr); err != nil {
		log.Fatalf("uno: %v", err)
	}
	ln, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		log.Fatalf("uno: cannot listen on %s: %v", cfg.Addr, err)
	}
	// The standalone server answers only the browser that was handed its link.
	// That link is printed and works once: the first visit trades it for a cookie,
	// so the copy of this line sitting in a terminal scrollback or a CI log is
	// dead by the time anyone reads it.
	guard := devguard.New("", ln.Addr().String())
	url := guard.URL("http://" + ln.Addr().String())
	fmt.Printf("Uno is running at %s\n", url)
	fmt.Printf("Local data: %s\n", dir)

	if cfg.OpenBrowser && !*noOpen {
		go openBrowser(url)
	}

	srv := server.New(cfg, dir, st, mgr, hub, media)
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		<-sig
		fmt.Println("\nShutting down.")
		srv.CancelStagedUploads()
		mgr.Stop()
		os.Exit(0)
	}()

	if err := srv.ServeGuarded(ln, guard.Wrap); err != nil {
		log.Fatalf("uno: server stopped: %v", err)
	}
}

// loopbackOnly refuses an address that is not the local machine. 0.0.0.0 and a
// bare port both mean "every interface", which for this server would mean
// handing the interface, and the account behind it, to the network.
func loopbackOnly(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("cannot read the listen address %q: %w", addr, err)
	}
	if host == "" {
		return fmt.Errorf("the listen address %q has no host, which means every interface; use 127.0.0.1", addr)
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return fmt.Errorf("the listen address %q is not an IP address; use 127.0.0.1", addr)
	}
	if !ip.IsLoopback() {
		return fmt.Errorf("refusing to listen on %s: the dev server is loopback only, use 127.0.0.1", addr)
	}
	return nil
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	if err := cmd.Start(); err != nil {
		log.Printf("uno: could not open a browser, visit %s", url)
	}
}
