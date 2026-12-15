package main

import (
	"os"

	"golang.org/x/sys/windows"
)

func main() {
	// Query the running user's profile, not an environment variable that
	// may belong to the installer service or point at arbitrary paths.
	dir, err := windows.KnownFolderPath(windows.FOLDERID_RoamingAppData, 0)
	if err != nil || dir == "" || cleanup(dir) != nil {
		// Windows Installer receives only an exit code, never a path or a
		// session ID. The GUI subsystem keeps this quiet in silent installs.
		os.Exit(1)
	}
}
