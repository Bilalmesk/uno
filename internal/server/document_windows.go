package server

import (
	"errors"
	"golang.org/x/sys/windows"
	"os/exec"
	"path/filepath"
	"unsafe"
)

// OPENFILENAMEW from commdlg.h. Keep the dialog from changing the core's cwd.
type saveDialog struct {
	Size                           uint32
	Owner, Instance                uintptr
	Filter, Custom                 *uint16
	CustomMax, Index               uint32
	File                           *uint16
	Max                            uint32
	Title                          *uint16
	TitleMax                       uint32
	Dir, Caption                   *uint16
	Flags                          uint32
	Offset, Extension              uint16
	Default                        *uint16
	Data, Hook, Template, Reserved uintptr
	ReservedSize, FlagsEx          uint32
}

func documentAction(action, path string) error {
	src, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	switch action {
	case "open":
		if needsConsent(path) {
			warning, _ := windows.UTF16PtrFromString("Open this " + filepath.Ext(path) + " file?\nIt may run programs or change your computer. Only open files you trust.\n\n" + filepath.Base(path))
			title, _ := windows.UTF16PtrFromString("Uno")
			answer, err := windows.MessageBox(0, warning, title, windows.MB_YESNO|windows.MB_ICONWARNING|windows.MB_DEFBUTTON2|windows.MB_SETFOREGROUND)
			if err != nil || answer != 6 /* IDYES */ {
				return err
			}
		}
		verb, _ := windows.UTF16PtrFromString("open")
		return windows.ShellExecute(0, verb, src, nil, nil, windows.SW_SHOWNORMAL)
	case "folder":
		dir, err := windows.GetWindowsDirectory()
		if err != nil {
			return err
		}
		cmd := exec.Command(filepath.Join(dir, "explorer.exe"), "/select,", path)
		if err = cmd.Start(); err != nil {
			return err
		}
		return cmd.Process.Release()
	case "save":
		var file [32768]uint16
		name, err := windows.UTF16FromString(filepath.Base(path))
		if err != nil {
			return err
		}
		copy(file[:], name)
		d := saveDialog{File: &file[0], Max: uint32(len(file)), Flags: 0x80000 | 0x800 | 0x8 | 0x2}
		d.Size = uint32(unsafe.Sizeof(d))
		dialog := windows.NewLazySystemDLL("comdlg32.dll")
		ok, _, _ := dialog.NewProc("GetSaveFileNameW").Call(uintptr(unsafe.Pointer(&d)))
		if ok == 0 {
			code, _, _ := dialog.NewProc("CommDlgExtendedError").Call()
			if code != 0 {
				return errors.New("Could not show Save As.")
			}
			return nil
		}
		ok, _, err = windows.NewLazySystemDLL("kernel32.dll").NewProc("CopyFileW").Call(uintptr(unsafe.Pointer(src)), uintptr(unsafe.Pointer(&file[0])), 0)
		if ok == 0 {
			return err
		}
		return nil
	}
	return errors.New("Unknown document action.")
}
