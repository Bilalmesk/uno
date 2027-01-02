//go:build unix

package tg

import (
	"os/exec"
	"syscall"
	"time"
)

// startBrowserGroup puts the browser in a process group of its own and makes the
// context stop that whole group rather than the single process the test started.
// Chrome starts helper processes of its own, and a kill that reaches only the
// browser leaves those behind on the runner.
func startBrowserGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}

// stopBrowserGroup kills whatever is left of the browser's group and reports
// whether a member survived. The group is the one the test created, so this
// reaches nothing the test did not start. checked is false where the group is not
// tracked, so a caller reports that it could not check rather than a pass.
func stopBrowserGroup(pid int) (survived, checked bool) {
	if pid <= 0 {
		return false, false
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(-pid, 0); err != nil {
			return false, true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return true, true
}

// processAlive reports whether a pid is still there.
func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

// waitGone waits for a pid to disappear: a process that has been killed but not
// reaped yet still answers a signal of 0.
func waitGone(pid int, within time.Duration) bool {
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		if !processAlive(pid) {
			return true
		}
		time.Sleep(10 * time.Millisecond)
	}
	return !processAlive(pid)
}
