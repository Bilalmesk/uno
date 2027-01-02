//go:build !windows

package server

import "errors"

func documentAction(action, path string) error { return errors.New("Open this download on Windows.") }
