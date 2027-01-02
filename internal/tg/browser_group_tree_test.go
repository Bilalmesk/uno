//go:build unix

package tg

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

const (
	fakeBrowserMode    = "UNO_FAKE_BROWSER_MODE"
	fakeBrowserPidFile = "UNO_FAKE_BROWSER_PID_FILE"
)

// TestTheBrowserGroupIsStopped proves the part the media test cannot show on its
// own: when the browser is stopped, the processes it started go with it. The tree
// is fake - this test binary re-executed twice - so the four endings can be
// produced without launching a browser four times, and the start and stop code
// the media test uses is the code under test here.
//
// The endings are: the test stops the browser after a result, the deadline stops
// it, the browser exits by itself and leaves a process behind, and the test
// cancels it. In each one the process the browser started has to be gone, and it
// has to have been running first, so no ending can pass vacuously.
func TestTheBrowserGroupIsStopped(t *testing.T) {
	switch os.Getenv(fakeBrowserMode) {
	case "grandchild":
		time.Sleep(2 * time.Minute)
		os.Exit(0)
	case "browser":
		spawnGrandchild()
		time.Sleep(2 * time.Minute)
		os.Exit(0)
	case "browser-exits":
		spawnGrandchild()
		os.Exit(0)
	}

	for _, ending := range []string{"success", "deadline", "early exit", "cancel"} {
		ending := ending
		t.Run(ending, func(t *testing.T) {
			pidFile := filepath.Join(t.TempDir(), "grandchild.pid")
			mode := "browser"
			timeout := 30 * time.Second
			switch ending {
			case "deadline":
				timeout = 2 * time.Second
			case "early exit":
				mode = "browser-exits"
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			self, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			cmd := exec.CommandContext(ctx, self, "-test.run=^TestTheBrowserGroupIsStopped$")
			cmd.Env = append(os.Environ(), fakeBrowserMode+"="+mode, fakeBrowserPidFile+"="+pidFile)
			startBrowserGroup(cmd)
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() { done <- cmd.Wait() }()
			grandchild := readPid(t, pidFile)
			if !processAlive(grandchild) {
				t.Fatalf("the process the browser started was not running, so this ending would prove nothing")
			}
			if ending == "success" || ending == "cancel" {
				cancel()
			}
			<-done
			survived, checked := stopBrowserGroup(cmd.Process.Pid)
			if !checked {
				t.Skip("this platform does not track the browser's process group")
			}
			if survived {
				t.Fatalf("a process the browser started outlived it")
			}
			if !waitGone(grandchild, 2*time.Second) {
				t.Fatalf("the process the browser started (%d) outlived it", grandchild)
			}
		})
	}
}

// spawnGrandchild starts a process the fake browser owns and records its pid, so
// the test can prove it was running before the ending and gone after it.
func spawnGrandchild() {
	self, err := os.Executable()
	if err != nil {
		os.Exit(4)
	}
	child := exec.Command(self, "-test.run=^TestTheBrowserGroupIsStopped$")
	child.Env = append(os.Environ(), fakeBrowserMode+"=grandchild")
	if err := child.Start(); err != nil {
		os.Exit(4)
	}
	_ = os.WriteFile(os.Getenv(fakeBrowserPidFile), []byte(strconv.Itoa(child.Process.Pid)), 0o600)
}

// readPid waits for the fake browser to record the pid of the process it started.
func readPid(t *testing.T, path string) int {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(path); err == nil && len(b) > 0 {
			if pid, err := strconv.Atoi(string(b)); err == nil && pid > 0 {
				return pid
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("the fake browser never recorded the pid of the process it started")
	return 0
}
