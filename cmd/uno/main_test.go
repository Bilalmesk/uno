package main

import "testing"

// The dev server is loopback only, and an address that means "every interface"
// is refused rather than bound.
func TestLoopbackOnlyRefusesEveryInterface(t *testing.T) {
	for _, addr := range []string{"0.0.0.0:8787", ":8787", "[::]:8787", "192.168.1.10:8787"} {
		if err := loopbackOnly(addr); err == nil {
			t.Fatalf("%q was accepted", addr)
		}
	}
	for _, addr := range []string{"127.0.0.1:8787", "[::1]:8787", "localhost:8787"} {
		if err := loopbackOnly(addr); err != nil {
			t.Fatalf("%q was refused: %v", addr, err)
		}
	}
}
