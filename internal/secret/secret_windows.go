//go:build windows

// Windows protects these blobs with DPAPI, which ties the key to the logged-in
// user account: another user on the same machine, or the file copied to another
// machine, cannot read them back.
package secret

import (
	"errors"
	"syscall"
	"unsafe"
)

var (
	crypt32  = syscall.NewLazyDLL("crypt32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procProtect   = crypt32.NewProc("CryptProtectData")
	procUnprotect = crypt32.NewProc("CryptUnprotectData")
	procLocalFree = kernel32.NewProc("LocalFree")
)

const cryptProtectUIForbidden = 0x1

type dataBlob struct {
	size uint32
	data *byte
}

func blobOf(b []byte) *dataBlob {
	if len(b) == 0 {
		return &dataBlob{}
	}
	return &dataBlob{size: uint32(len(b)), data: &b[0]}
}

func (b *dataBlob) bytes() []byte {
	if b.size == 0 || b.data == nil {
		return nil
	}
	out := make([]byte, b.size)
	copy(out, unsafe.Slice(b.data, b.size))
	return out
}

func protect(plain []byte) ([]byte, error) {
	in := blobOf(plain)
	entropy := blobOf(entropyValue)
	var out dataBlob
	ok, _, err := procProtect.Call(
		uintptr(unsafe.Pointer(in)),
		0,
		uintptr(unsafe.Pointer(entropy)),
		0,
		0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if ok == 0 {
		if err == syscall.Errno(0) {
			err = errors.New("CryptProtectData failed")
		}
		return nil, err
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.data)))
	return out.bytes(), nil
}

func unprotect(cipher []byte) ([]byte, error) {
	in := blobOf(cipher)
	entropy := blobOf(entropyValue)
	var out dataBlob
	ok, _, err := procUnprotect.Call(
		uintptr(unsafe.Pointer(in)),
		0,
		uintptr(unsafe.Pointer(entropy)),
		0,
		0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if ok == 0 {
		if err == syscall.Errno(0) {
			err = errors.New("CryptUnprotectData failed")
		}
		return nil, err
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.data)))
	return out.bytes(), nil
}

// Protected reports whether the platform encrypts secrets at rest.
func Protected() bool { return true }
