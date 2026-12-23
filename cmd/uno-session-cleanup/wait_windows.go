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
		held, err := ourProcesses(dir)
		if err != nil {
			return nil, err
		}
		var left []string
		for _, p := range held {
			left = append(left, p.name)
			windows.CloseHandle(p.handle)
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
	held, err := ourProcesses(dir)
	if err != nil {
		return err
	}
	for _, p := range held {
		// The handle was opened on this process object, so the pid cannot have
		// been recycled into someone else's between finding it and ending it.
		_ = windows.TerminateProcess(p.handle, 1)
		windows.CloseHandle(p.handle)
	}
	return waitClear(clear, timeout-graceful, poll)
}

// held is a running process of ours, with the handle that identifies it.
type held struct {
	name   string
	handle windows.Handle
}

// ourProcesses finds the app's own processes and opens each one in the same
// pass it finds it, so nothing acts on a bare pid afterwards: a pid is a number
// the system can hand to a different program the moment the first one exits, and
// an uninstaller that terminated on a stale number would kill a stranger.
//
// The image is checked by its full path, not by its name: a same-named binary in
// another folder is not ours, and the app's files are the ones the installer is
// removing.
func ourProcesses(dir string) ([]held, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)
	expected := make(map[string]string, len(appExes))
	for _, name := range appExes {
		expected[strings.ToLower(name)] = filepath.Join(dir, name)
	}
	var found []held
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		name := strings.ToLower(windows.UTF16ToString(entry.ExeFile[:]))
		want, ok := expected[name]
		if !ok {
			continue
		}
		handle, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, entry.ProcessID)
		if err != nil {
			continue // it left between the snapshot and the open
		}
		running, err := imagePath(handle)
		if err != nil || !sameImage(running, want) {
			windows.CloseHandle(handle)
			continue
		}
		found = append(found, held{name: name, handle: handle})
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return nil, err
	}
	return found, nil
}

// imagePath is the full path of the executable a handle refers to.
func imagePath(handle windows.Handle) (string, error) {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(handle, 0, &buf[0], &size); err != nil {
		return "", err
	}
	return windows.UTF16ToString(buf[:size]), nil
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
