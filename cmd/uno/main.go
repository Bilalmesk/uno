// Command uno runs the Uno desktop client: a local server that speaks MTProto
// to Telegram and serves the UI in your browser.
package main

import (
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

	"uno/internal/config"
	"uno/internal/server"
	"uno/internal/store"
	"uno/internal/tg"
)

func main() {
	addr := flag.String("addr", "", "listen address, e.g. 127.0.0.1:8787")
	noOpen := flag.Bool("no-open", false, "do not open a browser window")
	flag.Parse()

	dir, err := config.Dir()
	if err != nil {
		log.Fatalf("uno: cannot find a config directory: %v", err)
	}
	cfg, err := config.Load(dir)
	if err != nil {
		log.Printf("uno: config was unreadable, starting from defaults: %v", err)
	}
	if *addr != "" {
		cfg.Addr = *addr
	}
	if err := cfg.Save(dir); err != nil {
		log.Printf("uno: cannot save config: %v", err)
	}

	st, err := store.Open(filepath.Join(dir, "uno.db"))
	if err != nil {
		log.Fatalf("uno: cannot open the local store: %v", err)
	}
	defer st.Close()

	hub := tg.NewHub()
	mgr := tg.New(dir, cfg, st, hub)
	mgr.Start()
	defer mgr.Stop()

	ln, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		log.Fatalf("uno: cannot listen on %s: %v", cfg.Addr, err)
	}
	url := "http://" + ln.Addr().String()
	fmt.Printf("Uno is running at %s\n", url)
	fmt.Printf("Local data: %s\n", dir)

	if cfg.OpenBrowser && !*noOpen {
		go openBrowser(url)
	}

	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		<-sig
		fmt.Println("\nShutting down.")
		mgr.Stop()
		os.Exit(0)
	}()

	srv := server.New(cfg, dir, st, mgr, hub)
	if err := srv.Serve(ln); err != nil {
		log.Fatalf("uno: server stopped: %v", err)
	}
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
