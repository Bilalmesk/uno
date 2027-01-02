//go:build !windows

package server

func localClock() [][2]int64 { return nil }
