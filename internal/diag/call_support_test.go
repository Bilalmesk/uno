package diag

import "testing"

// The generation guard is what keeps a call that finished under a former
// authorization out of the current session's report. It is tested here, where a
// generation can be made genuinely old, rather than through the HTTP handler.
func TestCallSupportDropsAFormerAuthorization(t *testing.T) {
	var c CallSupport
	current := c.Generation()
	c.Record(current, CallSnapshot{Connections: 2, Stage: "open_transport"})
	if got := c.Snapshot(); got.Connections != 2 {
		t.Fatalf("snapshot = %+v, want the record from the current generation", got)
	}

	// A new authorization: the old generation is now former.
	c.Clear()
	if got := c.Snapshot(); got != (CallSnapshot{}) {
		t.Fatalf("snapshot = %+v, want nothing after a new authorization", got)
	}
	c.Record(current, CallSnapshot{Connections: 4, Stage: "connected"})
	if got := c.Snapshot(); got != (CallSnapshot{}) {
		t.Fatalf("snapshot = %+v, a late completion from a former authorization must record nothing", got)
	}

	// The new generation records normally.
	c.Record(c.Generation(), CallSnapshot{Connections: 1, TurnUsable: 1, RelayAvailable: true, ICE: "completed"})
	got := c.Snapshot()
	if got.Connections != 1 || !got.RelayAvailable || got.ICE != "completed" {
		t.Fatalf("snapshot = %+v, want the current authorization's call", got)
	}
}
