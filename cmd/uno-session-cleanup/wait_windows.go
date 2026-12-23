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

// waitExit asks the app to leave, insists, and then waits for its files to be
// deletable - all of it inside the bound, because an uninstall that hangs is
// worse than one that fails. Asking alone is not enough: the shell is a tray
// app, and an uninstall that only asks leaves it running and its files behind.
func waitExit(dir string, timeout, poll time.Duration) error {
	clear := func() ([]string, error) {
		running, err := runningProcesses(appExes)
		if err != nil {
			return nil, err
		}
		var left []string
		for _, p := range running {
			left = append(left, p.name)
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
	}
	// Half the bound for the app to leave by itself, half for the files to be
	// free once it has been terminated.
	graceful := timeout / 2
	if err := waitClear(clear, graceful, poll); err == nil {
		return nil
	}
	running, err := runningProcesses(appExes)
	if err != nil {
		return err
	}
	for _, p := range running {
		if proc, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(p.pid)); err == nil {
			_ = windows.TerminateProcess(proc, 1)
			windows.CloseHandle(proc)
		}
	}
	return waitClear(clear, timeout-graceful, poll)
}

// process is one running instance of an app executable.
type process struct {
	name string
	pid  uint32
}

// runningProcesses lists the processes running under any of names.
func runningProcesses(names []string) ([]process, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)
	want := make(map[string]bool, len(names))
	for _, name := range names {
		want[strings.ToLower(name)] = true
	}
	var found []process
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		name := strings.ToLower(windows.UTF16ToString(entry.ExeFile[:]))
		if want[name] {
			found = append(found, process{name: name, pid: entry.ProcessID})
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
