//go:build !unix

package tg

import (
	"os/exec"
	"time"
)

// On a platform without process groups the browser is stopped as the process the
// test started and nothing here claims anything about what it started. checked is
// false so a caller reports that it could not check rather than a pass.
func startBrowserGroup(cmd *exec.Cmd) {}

func stopBrowserGroup(pid int) (survived, checked bool) { return false, false }

func processAlive(pid int) bool { return false }

func waitGone(pid int, within time.Duration) bool { return false }
