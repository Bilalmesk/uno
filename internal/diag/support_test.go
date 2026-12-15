package diag

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSupportCollectorIsBoundedAndIsolated(t *testing.T) {
	var a, b Collector
	for range CountLimit + 8 {
		a.Record(Upload, OK)
		a.Record(Upload, Offline)
	}
	a.Record(Thumbnail, Outcome("PRIVATE_SENTINEL"))
	b.Record(Thumbnail, ExpiredReference)
	a.Record(Operation(255), Refused)
	got := a.Snapshot()
	if got.Upload != (Summary{CountLimit, CountLimit, Offline}) ||
		got.Thumbnail != (Summary{0, 1, Unknown}) {
		t.Fatalf("incorrect support bounds: %+v", got)
	}
	raw, err := json.Marshal(got)
	if err != nil || strings.Contains(string(raw), "PRIVATE_SENTINEL") {
		t.Fatal("support outcomes are not allowlisted")
	}
	a.Clear()
	if a.Snapshot() != (Snapshot{}) || b.Snapshot().Thumbnail.LastFailure != ExpiredReference ||
		b.Snapshot().Upload != (Summary{}) {
		t.Fatal("collectors share state")
	}
}
