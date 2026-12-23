package main

import (
	"os"
	"time"

	"golang.org/x/sys/windows"
)

func main() {
	// --wait-exit <install dir> is the installer's wait: the files cannot be
	// removed while the app still holds them, and an uninstall that removes
	// what it can and reports success is the half-finished one. It waits,
	// bounded, and fails rather than call that done.
	if len(os.Args) >= 3 && os.Args[1] == "--wait-exit" {
		if waitExit(os.Args[2], 20*time.Second, 100*time.Millisecond) != nil {
			os.Exit(1)
		}
		return
	}
	// Query the running user's profile, not an environment variable that
	// may belong to the installer service or point at arbitrary paths.
	dir, err := windows.KnownFolderPath(windows.FOLDERID_RoamingAppData, 0)
	if err != nil || dir == "" || cleanup(dir) != nil {
		// Windows Installer receives only an exit code, never a path or a
		// session ID. The GUI subsystem keeps this quiet in silent installs.
		os.Exit(1)
	}
}
