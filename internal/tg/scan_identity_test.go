package tg

import (
	"context"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/catalog"
	"uno/internal/store"
)

// A near-title match is not proof of a production identity. In particular,
// another channel's confirmed match must not be inherited by a new document.
func TestVaultScanKeepsUnverifiedNearTitlesSeparate(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	known := catalog.SeriesKey("The Last King")
	want := catalog.SeriesKey("The Lost King")
	if known == want {
		t.Fatal("fixture requires distinct source keys")
	}
	if err := st.PutVaultItem(store.VaultItem{
		PeerKey: "chat:8", MsgID: 5, SeriesKey: known, Title: "The Last King",
		Season: 1, Episode: 1, Quality: "1080p", FileID: 9005, Size: 1024,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetMatch(store.VaultMatch{
		SeriesKey: known, TMDbID: 123, Title: "The Last King", Confirmed: true,
	}); err != nil {
		t.Fatal(err)
	}
	jobID, err := st.EnqueueDownload(store.Download{
		MediaID: "chat:8:5", Variant: "original", FileID: 9005,
		PeerKey: "chat:8", MsgID: 5, Size: 1024,
		FileName: "original.mkv", Path: "saved/original.mkv",
	})
	if err != nil {
		t.Fatal(err)
	}
	before, found, err := st.GetDownload(jobID)
	if err != nil || !found {
		t.Fatalf("seed job: %v %v", found, err)
	}
	m := &Manager{st: st}
	scan := func() {
		t.Helper()
		count, err := m.scanPages(t.Context(), "chat:9", 0, func(_ context.Context, offset, _ int) ([]tg.MessageClass, error) {
			if offset != 0 {
				return nil, nil
			}
			return []tg.MessageClass{
				videoMessage(2, "The Lost King S01E01"),
				videoMessage(1, "The Last King S01E01"),
			}, nil
		}, nil)
		if err != nil || count != 2 {
			t.Fatalf("scan: %d %v", count, err)
		}
		items, err := st.VaultItems("chat:9")
		if err != nil || len(items) != 2 {
			t.Fatalf("scan items: %+v %v", items, err)
		}
		for _, item := range items {
			key := known
			if item.MsgID == 2 {
				key = want
			}
			if item.SeriesKey != key || item.FileID != int64(9000+item.MsgID) || item.Size != 1024 {
				t.Fatalf("source document/key changed: %+v; want key %q", item, key)
			}
		}
	}
	scan()
	// Rescan the exact same posts: no alias rewrite or implicit regroup.
	scan()
	match, found, err := st.MatchOf(known)
	if err != nil || !found || !match.Confirmed || match.TMDbID != 123 {
		t.Fatalf("existing match changed: %+v %v %v", match, found, err)
	}
	if _, found, err := st.MatchOf(want); err != nil || found {
		t.Fatalf("unverified title inherited a match: %v %v", found, err)
	}
	after, found, err := st.GetDownload(jobID)
	if err != nil || !found || after != before {
		t.Fatalf("existing download changed: before %+v, after %+v, %v", before, after, err)
	}
	other, err := st.VaultItems("chat:8")
	if err != nil || len(other) != 1 || other[0].SeriesKey != known || other[0].FileID != 9005 {
		t.Fatalf("other channel changed: %+v %v", other, err)
	}
}
