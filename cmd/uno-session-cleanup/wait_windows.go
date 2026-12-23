//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// appExes are the two processes the installer removes the files of. A running
// one keeps its image mapped, and Windows will not delete a mapped executable:
// the installer treats that as a warning and reports success with the shell
// still on disk, which is the half-finished uninstall this wait stops.
var appExes = []string{"uno-shell.exe", "uno.exe"}

// waitExit waits, for at most timeout, until neither app is running and both
// files can be opened for deletion. The bound is the point: an uninstall that
// hangs is worse than one that fails.
func waitExit(dir string, timeout, poll time.Duration) error {
	return waitClear(func() ([]string, error) {
		left, err := runningNames(appExes)
		if err != nil {
			return nil, err
		}
		for _, name := range appExes {
			ok, err := deletable(filepath.Join(dir, name))
			if err != nil {
				return nil, err
			}
			if !ok {
				left = append(left, name+" (held open)")
			}
		}
		return left, nil
	}, timeout, poll)
}

// runningNames lists which of names a process is running under.
func runningNames(names []string) ([]string, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)
	want := make(map[string]bool, len(names))
	for _, name := range names {
		want[strings.ToLower(name)] = true
	}
	var found []string
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		name := strings.ToLower(windows.UTF16ToString(entry.ExeFile[:]))
		if want[name] {
			found = append(found, name)
		}
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return nil, err
	}
	return found, nil
}

// deletable reports whether the installer would be able to remove the file: an
// executable that is mapped or open refuses a delete-access open, and that
// refusal is the answer rather than an error.
func deletable(path string) (bool, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false, err
	}
	handle, err := windows.CreateFile(p, windows.DELETE,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, windows.ERROR_FILE_NOT_FOUND) ||
		errors.Is(err, windows.ERROR_PATH_NOT_FOUND) {
		return true, nil
	}
	if err != nil {
		return false, nil
	}
	windows.CloseHandle(handle)
	return true, nil
}
