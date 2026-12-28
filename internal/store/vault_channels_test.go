package store

import "testing"

func TestVaultChannelsListsEveryChannelWithItsOwnScanState(t *testing.T) {
	st := openTest(t)
	peer := func(key, kind, title, username string, deleted bool) {
		t.Helper()
		if err := st.UpsertPeer(Peer{Key: key, Kind: kind, Title: title, Username: username, Deleted: deleted}); err != nil {
			t.Fatal(err)
		}
	}
	joined := func(peerKey string) {
		t.Helper()
		if err := st.UpsertDialog(Dialog{PeerKey: peerKey}); err != nil {
			t.Fatal(err)
		}
	}
	put := func(peerKey string, msgID int, quality string, size int64) {
		t.Helper()
		if err := st.PutVaultItem(VaultItem{PeerKey: peerKey, MsgID: msgID, Quality: quality, Size: size}); err != nil {
			t.Fatal(err)
		}
	}

	peer("channel:9", KindChannel, "Scanned", "scanned", false)
	joined("channel:9")
	put("channel:9", 100, "1080p", 80)
	put("channel:9", 100, "720p", 40)
	put("channel:9", 101, "1080p", 0)
	put("channel:9", 102, "720p", -1)
	if err := st.FinishVaultScan("channel:9", 102, 3, "vault:scan:cursor:channel:9"); err != nil {
		t.Fatal(err)
	}
	peer("channel:10", KindChannel, "Unscanned", "", false)
	joined("channel:10")
	put("channel:10", 5, "1080p", 9000)
	peer("chat:11", KindChat, "Empty group", "", false)
	joined("chat:11")
	peer("user:12", KindUser, "A person", "person", false)
	joined("user:12")
	put("user:12", 1, "1080p", 1)
	// Left the chat list after it was indexed: no dialog row, but the index still
	// holds its rows, so it must not vanish from the screen that reports them.
	peer("channel:14", KindChannel, "Left but indexed", "", false)
	put("channel:14", 2, "1080p", 5)
	// Previewed from a link and never joined: a peer row, no dialog, no index.
	peer("channel:15", KindChannel, "Not joined", "", false)

	channels, err := st.VaultChannels()
	if err != nil {
		t.Fatal(err)
	}
	if len(channels) != 4 {
		t.Fatalf("got %d channels, want 4 (scanned, unscanned, empty group, left but indexed): %+v", len(channels), channels)
	}

	byKey := map[string]VaultChannel{}
	for _, c := range channels {
		byKey[c.PeerKey] = c
	}
	scanned, ok := byKey["channel:9"]
	if !ok {
		t.Fatalf("the scanned channel is missing: %+v", channels)
	}
	if scanned.IndexedPosts != 3 || scanned.IndexedVariants != 4 ||
		scanned.KnownBytes != 120 || scanned.UnknownSizeVariants != 2 {
		t.Fatalf("scanned channel counts = %+v, want 3 posts, 4 variants, 120 bytes, 2 unknown", scanned)
	}
	if !scanned.ScanCompleted || scanned.ScannedAt == 0 {
		t.Fatalf("a finished scan must carry a completion and a date: %+v", scanned)
	}
	if scanned.Title != "Scanned" || scanned.Username != "scanned" {
		t.Fatalf("title and username must come from the peer row: %+v", scanned)
	}

	unscanned, ok := byKey["channel:10"]
	if !ok {
		t.Fatalf("the indexed but never-scanned channel is missing: %+v", channels)
	}
	if unscanned.IndexedPosts != 1 || unscanned.KnownBytes != 9000 {
		t.Fatalf("unscanned channel counts = %+v, want 1 post and 9000 bytes", unscanned)
	}
	if unscanned.ScanCompleted || unscanned.ScannedAt != 0 {
		t.Fatalf("a channel with no scan must not claim one: %+v", unscanned)
	}

	empty, ok := byKey["chat:11"]
	if !ok {
		t.Fatalf("a joined group with nothing indexed must still be listed: %+v", channels)
	}
	if empty.IndexedPosts != 0 || empty.ScanCompleted || empty.ScannedAt != 0 || empty.Title != "Empty group" {
		t.Fatalf("empty group = %+v, want zero counts, no scan, and its title", empty)
	}

	if _, ok := byKey["user:12"]; ok {
		t.Fatal("a person is not a channel and must not be listed")
	}
	left, ok := byKey["channel:14"]
	if !ok || left.IndexedPosts != 1 {
		t.Fatalf("a channel that left the chat list but still has indexed rows must be listed: %+v", channels)
	}
	if _, ok := byKey["channel:15"]; ok {
		t.Fatal("a channel previewed from a link and never joined must not be listed")
	}

	if channels[0].PeerKey != "channel:9" {
		t.Fatalf("order = %+v, want the channel with the most indexed posts first", channels)
	}
	// Indexed channels come before the empty group, and the empty group still
	// appears rather than being dropped from the list.
	if channels[3].PeerKey != "chat:11" {
		t.Fatalf("order = %+v, want the empty group last", channels)
	}
}

func TestVaultChannelsIsEmptyNotNilWithoutChannels(t *testing.T) {
	st := openTest(t)
	channels, err := st.VaultChannels()
	if err != nil {
		t.Fatal(err)
	}
	if channels == nil || len(channels) != 0 {
		t.Fatalf("got %#v, want an empty slice", channels)
	}
}

func TestVaultChannelsMatchesThePerChannelStats(t *testing.T) {
	st := openTest(t)
	if err := st.UpsertPeer(Peer{Key: "channel:9", Kind: KindChannel, Title: "Same"}); err != nil {
		t.Fatal(err)
	}
	sizes := []int64{80, 0, -1, 65}
	for i, size := range sizes {
		if err := st.PutVaultItem(VaultItem{PeerKey: "channel:9", MsgID: 100 + i%2, Quality: []string{"1080p", "720p"}[i%2], Size: size}); err != nil {
			t.Fatal(err)
		}
	}
	stats, err := st.VaultIndexStatsOf("channel:9")
	if err != nil {
		t.Fatal(err)
	}
	channels, err := st.VaultChannels()
	if err != nil {
		t.Fatal(err)
	}
	if len(channels) != 1 {
		t.Fatalf("got %+v, want one channel", channels)
	}
	c := channels[0]
	if c.IndexedPosts != stats.IndexedPosts || c.IndexedVariants != stats.IndexedVariants ||
		c.KnownBytes != stats.KnownBytes || c.UnknownSizeVariants != stats.UnknownSizeVariants ||
		c.ScanCompleted != stats.ScanCompleted {
		t.Fatalf("the list row %+v disagrees with the channel's own stats %+v", c, stats)
	}
}
