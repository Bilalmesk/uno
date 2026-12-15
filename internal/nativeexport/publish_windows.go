package nativeexport

import "golang.org/x/sys/windows"

func publish(from, to string) error {
	src, err := windows.UTF16PtrFromString(from)
	if err != nil {
		return err
	}
	dst, err := windows.UTF16PtrFromString(to)
	if err != nil {
		return err
	}
	// MoveFile cannot replace existing destinations and works on local
	// filesystems that do not support NTFS-style links, such as exFAT.
	return windows.MoveFile(src, dst)
}
