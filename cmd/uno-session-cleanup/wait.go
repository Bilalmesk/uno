// Waiting for the app to leave before the installer removes its files.
package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

// errStillThere is what the helper returns when the bound ran out with the app
// still holding its files.
var errStillThere = errors.New("the app did not leave")

// waitClear polls clear until it says nothing is in the way, or until the bound
// runs out. clear returns what is still holding the uninstall up, so a failure
// names it instead of saying "timed out".
func waitClear(clear func() ([]string, error), timeout, poll time.Duration) error {
	if poll <= 0 {
		poll = 100 * time.Millisecond
	}
	deadline := time.Now().Add(timeout)
	for {
		left, err := clear()
		if err != nil {
			return err
		}
		if len(left) == 0 {
			return nil
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("%w: %s after %s", errStillThere, strings.Join(left, ", "), timeout)
		}
		time.Sleep(poll)
	}
}

// sameImage compares two executable paths. A path on Windows is not
// case-sensitive and a process reports its own spelling of it, so the comparison
// folds case - but it compares the whole path, not the file name: a same-named
// binary in another folder is not the app the installer is removing.
func sameImage(running, expected string) bool {
	return strings.EqualFold(filepath.Clean(running), filepath.Clean(expected))
}
