//go:build windows

package nativeexport

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func downloadsKnownFolder() (string, error) {
	return windows.KnownFolderPath(windows.FOLDERID_Downloads, 0)
}

// Pin real directory entries from the drive root through the selected folder.
// Do not share write or delete access to the pinned directories
// while path-based staging/publishing is using the directory. Do not follow
// junctions, symbolic links, mount points or other reparse points.
func lockDownloadDir(path string) (func(), error) {
	drive := filepath.VolumeName(path)
	if !validLocalDir(path) || len(drive) != 2 || drive[1] != ':' ||
		!((drive[0] >= 'A' && drive[0] <= 'Z') || (drive[0] >= 'a' && drive[0] <= 'z')) ||
		strings.Contains(strings.TrimPrefix(path, drive), ":") {
		return nil, ErrDownloadFolder
	}
	current := drive + `\`
	root, err := windows.UTF16PtrFromString(current)
	if err != nil {
		return nil, ErrDownloadFolder
	}
	switch windows.GetDriveType(root) {
	case windows.DRIVE_FIXED, windows.DRIVE_REMOVABLE, windows.DRIVE_RAMDISK:
	default:
		return nil, ErrDownloadFolder
	}
	var handles []windows.Handle
	release := func() {
		for i := len(handles) - 1; i >= 0; i-- {
			_ = windows.CloseHandle(handles[i])
		}
	}
	pin := func(name string) bool {
		p, err := windows.UTF16PtrFromString(name)
		if err != nil {
			return false
		}
		h, err := windows.CreateFile(p, windows.FILE_LIST_DIRECTORY|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ,
			nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
		if err != nil {
			return false
		}
		handles = append(handles, h)
		var info windows.ByHandleFileInformation
		return windows.GetFileInformationByHandle(h, &info) == nil &&
			info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0 &&
			info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0
	}
	if !pin(current) {
		release()
		return nil, ErrDownloadFolder
	}
	for _, part := range strings.FieldsFunc(strings.TrimPrefix(path, drive), func(r rune) bool { return r == '\\' || r == '/' }) {
		if strings.TrimRight(part, ". ") != part || strings.ContainsAny(part, `*?"<>|`) {
			release()
			return nil, ErrDownloadFolder
		}
		current = filepath.Join(current, part)
		if !pin(current) {
			release()
			return nil, ErrDownloadFolder
		}
	}
	return release, nil
}
