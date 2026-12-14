//go:build !windows

// Off Windows there is no per-user key store to lean on, so the file is kept
// owner-only (0600) in the user's config directory and nothing more is claimed.
package secret

func protect(plain []byte) ([]byte, error) { return plain, nil }

func unprotect(cipher []byte) ([]byte, error) { return cipher, nil }

// Protected reports whether the platform encrypts secrets at rest.
func Protected() bool { return false }
