//go:build !windows

package nativeexport

import "os"

func publish(from, to string) error { return os.Link(from, to) }
