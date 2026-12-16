//go:build windows

package nativeexport

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

// writePinnedAutomaticVideo publishes within the already-pinned directory
// by renaming the original staging handle. A full-path MoveFile would try
// to reopen the parent for write access, which the pin intentionally refuses.
func writePinnedAutomaticVideo(ctx context.Context, directory, filename string, size int64, fetch func(context.Context, *os.File) error) (result error) {
	if err := ctx.Err(); err != nil {
		return err
	}
	destination := filepath.Join(directory, filename)
	if !Destination(destination) || size <= 0 {
		return ErrVideoType
	}
	if _, err := os.Lstat(destination); err == nil {
		return ErrExists
	} else if !errors.Is(err, os.ErrNotExist) {
		return ErrDownloadFolder
	}

	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return errors.New("Uno could not write to the selected folder.")
	}
	name := filepath.Join(directory, fmt.Sprintf(".uno-video-%x.part", nonce))
	ptr, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return ErrDownloadFolder
	}
	handle, err := windows.CreateFile(ptr, windows.GENERIC_READ|windows.GENERIC_WRITE|windows.DELETE, windows.FILE_SHARE_READ,
		nil, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return errors.New("Uno could not write to the selected folder.")
	}
	out := os.NewFile(uintptr(handle), name)
	if out == nil {
		discardErr := discardVideoStage(handle)
		_ = windows.CloseHandle(handle)
		if discardErr != nil {
			return errors.New("Uno could not open or remove the unfinished video in the chosen folder.")
		}
		return errors.New("Uno could not open the video staging file.")
	}
	published := false
	defer func() {
		var discardErr error
		if !published {
			// Dispose of the original file by handle, not by a newly
			// resolved path. A close then releases the deletion.
			discardErr = discardVideoStage(handle)
		}
		_ = out.Close()
		if discardErr != nil {
			// After closing, a path lookup need not refer to our original
			// file anymore. Do not try to delete anything by name.
			result = fmt.Errorf("%w; Uno could not remove the unfinished video from the chosen folder.", result)
		}
	}()
	if err := fetch(ctx, out); err != nil {
		return err
	}
	stat, err := out.Stat()
	if err != nil || stat.Size() != size {
		return errors.New("The video transfer was incomplete. No file was saved.")
	}
	if err := out.Sync(); err != nil {
		return errors.New("Uno could not finish writing the video.")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := renameVideoInPlace(handle, filename); err != nil {
		if status, ok := err.(windows.NTStatus); ok {
			err = status.Errno()
		}
		if errors.Is(err, os.ErrExist) {
			return ErrExists
		}
		return fmt.Errorf("Uno could not publish the video in the chosen folder: %w", err)
	}
	published = true
	return nil
}

func discardVideoStage(handle windows.Handle) error {
	discard := byte(1)
	var iosb windows.IO_STATUS_BLOCK
	return windows.NtSetInformationFile(handle, &iosb, &discard, 1, windows.FileDispositionInformation)
}

func renameVideoInPlace(handle windows.Handle, filename string) error {
	// A simple name and a null root are the documented same-directory
	// FILE_RENAME_INFORMATION form. The source is the open file, not a path.
	if !validVideoFilename(filename) {
		return ErrVideoType
	}
	name, err := windows.UTF16FromString(filename)
	if err != nil {
		return ErrVideoType
	}
	type renameInformation struct {
		replace uint32
		root    windows.Handle
		length  uint32
		name    [1]uint16
	}
	var layout renameInformation
	buf := make([]byte, int(unsafe.Sizeof(layout))+2*len(name))
	info := (*renameInformation)(unsafe.Pointer(&buf[0]))
	// The zero root means same parent; ReplaceIfExists is deliberately false.
	info.length = uint32(2 * (len(name) - 1))
	offset := int(unsafe.Offsetof(layout.name))
	copy(unsafe.Slice((*uint16)(unsafe.Pointer(&buf[offset])), len(name)), name)
	var iosb windows.IO_STATUS_BLOCK
	return windows.NtSetInformationFile(handle, &iosb, &buf[0], uint32(len(buf)), windows.FileRenameInformation)
}
