package store

import (
	"context"
	"errors"
	"testing"
)

func TestDialogSnapshotProvenance(t *testing.T) {
	ctx := context.Background()
	st := openTest(t)
	const peer, other = "user:720", "user:721"
	row := func(k string, top, inbox, unread, mentions int, order int64) Dialog {
		return Dialog{PeerKey: k, TopMessage: top, ReadInbox: inbox, Unread: unread, UnreadMentions: mentions, OrderTS: order}
	}
	put := func(d Dialog) {
		t.Helper()
		if err := st.UpsertDialog(d); err != nil {
			t.Fatal(err)
		}
	}
	apply := func(token DialogSnapshotToken, d Dialog) {
		t.Helper()
		if err := st.UpsertDialogSnapshot(token, d); err != nil {
			t.Fatal(err)
		}
	}
	check := func(k string, top, inbox, unread, mentions int, order int64) {
		t.Helper()
		got := findDialog(t, st, k)
		if got.TopMessage != top || got.ReadInbox != inbox || got.Unread != unread || got.UnreadMentions != mentions || got.OrderTS != order {
			t.Fatalf("dialog %s: got top/inbox/count/mentions/order %d/%d/%d/%d/%d, want %d/%d/%d/%d/%d", k, got.TopMessage, got.ReadInbox, got.Unread, got.UnreadMentions, got.OrderTS, top, inbox, unread, mentions, order)
		}
	}
	put(row(peer, 11, 7, 4, 1, 30))
	put(row(other, 5, 2, 1, 0, 10))
	beforeRead := st.BeginDialogSnapshot()
	ok, err := st.ConfirmReadThrough(ctx, peer, 11)
	if err != nil || !ok {
		t.Fatalf("read failed: %v %v", ok, err)
	}
	afterRead := st.BeginDialogSnapshot()
	if err := st.TouchDialogMention(peer, 12, 40, 1, 1); err != nil {
		t.Fatal(err)
	}
	check(peer, 12, 11, 1, 1, 40)
	apply(beforeRead, row(peer, 9, 7, 2, 1, 20))
	check(peer, 12, 11, 1, 1, 40)
	apply(afterRead, row(peer, 11, 11, 0, 0, 30))
	apply(afterRead, row(peer, 11, 11, 0, 0, 30))
	check(peer, 12, 11, 1, 1, 40)
	// Another peer in the very same old response remains useful.
	apply(beforeRead, row(other, 6, 2, 2, 0, 15))
	check(other, 6, 2, 2, 0, 15)
	st.EndDialogSnapshot(beforeRead)
	st.EndDialogSnapshot(afterRead)
	// Newer request wins even when an older request completes last.
	first, second := st.BeginDialogSnapshot(), st.BeginDialogSnapshot()
	apply(second, row(peer, 13, 11, 2, 1, 50))
	apply(first, row(peer, 12, 11, 1, 1, 40))
	check(peer, 13, 11, 2, 1, 50)
	st.EndDialogSnapshot(first)
	st.EndDialogSnapshot(second)
	// A fresh authoritative page after deletion may lower top and counts.
	if err := st.UpsertMessage(Message{PeerKey: peer, MsgID: 13, TS: 50, Text: "deleted fixture"}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteMessage(peer, 13); err != nil {
		t.Fatal(err)
	}
	fresh := st.BeginDialogSnapshot()
	apply(fresh, row(peer, 12, 12, 0, 0, 40))
	check(peer, 12, 12, 0, 0, 40)
	st.EndDialogSnapshot(fresh)
	// A closed token cannot be replayed, and cannot be applied to another account.
	if err := st.UpsertDialogSnapshot(fresh, row(peer, 99, 12, 1, 0, 99)); !errors.Is(err, ErrDialogSnapshotExpired) {
		t.Fatalf("closed token accepted: %v", err)
	}
	otherStore := openTest(t)
	otherToken := otherStore.BeginDialogSnapshot()
	defer otherStore.EndDialogSnapshot(otherToken)
	if err := otherStore.UpsertDialogSnapshot(fresh, row(peer, 99, 12, 1, 0, 99)); !errors.Is(err, ErrDialogSnapshotExpired) {
		t.Fatalf("cross-account token accepted: %v", err)
	}
	if len(st.dialogRevisions) != 0 || len(st.dialogRequests) != 0 {
		t.Fatal("completed snapshots retained peer state")
	}
}

func TestDialogSnapshotOverflow(t *testing.T) {
	st := openTest(t)
	token := st.BeginDialogSnapshot()
	st.dialogMu.Lock()
	for i := 0; i < maxDialogRevisionPeers; i++ {
		st.dialogRevisions[string(rune(i+1))] = dialogRevision{mutation: 2}
	}
	st.dialogMu.Unlock()
	if err := st.TouchDialogMention("user:999", 12, 1, 1, 0); err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertDialogSnapshot(token, Dialog{PeerKey: "user:999", TopMessage: 10}); !errors.Is(err, ErrDialogSnapshotExpired) {
		t.Fatalf("overflow silently admitted old token: %v", err)
	}
	st.EndDialogSnapshot(token)
}


// A read alone (without an arrival or any other mutation) fences a page that
// was requested before the receipt. The live-arrival fixture cannot detect a
// missing read fence because that other mutation would also invalidate it.
func TestDialogSnapshotConfirmedReadAlone(t *testing.T) {
	st := openTest(t)
	const key = "user:735"
	if err := st.UpsertDialog(Dialog{PeerKey: key, TopMessage: 12, ReadInbox: 7, Unread: 5, UnreadMentions: 1, OrderTS: 30}); err != nil {
		t.Fatal(err)
	}
	token := st.BeginDialogSnapshot()
	defer st.EndDialogSnapshot(token)
	ok, err := st.ConfirmReadThrough(context.Background(), key, 12)
	if err != nil || !ok {
		t.Fatalf("confirm read: %v %v", ok, err)
	}
	if err := st.UpsertDialogSnapshot(token, Dialog{PeerKey: key, TopMessage: 20, ReadInbox: 7, Unread: 13, UnreadMentions: 2, OrderTS: 31}); err != nil {
		t.Fatal(err)
	}
	got := findDialog(t, st, key)
	if got.TopMessage != 12 || got.ReadInbox != 12 || got.Unread != 0 || got.UnreadMentions != 0 || got.OrderTS != 30 {
		t.Fatalf("a page fetched before the read put the badge back: %+v", got)
	}
}

// A token proves the request started after our last local mutation, not that
// the returned server page was newer. Equal-cursor/lower-top pages may not
// decrease the badge or rewind top/order so the next duplicate clears it.
func TestDialogSnapshotRepeatingOlderTopCannotLowerCounts(t *testing.T) {
	st := openTest(t)
	const key = "user:736"
	put := func(d Dialog) {
		t.Helper()
		token := st.BeginDialogSnapshot()
		defer st.EndDialogSnapshot(token)
		if err := st.UpsertDialogSnapshot(token, d); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.UpsertDialog(Dialog{PeerKey: key, TopMessage: 101, ReadInbox: 50, Unread: 5, UnreadMentions: 2, OrderTS: 40}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		put(Dialog{PeerKey: key, TopMessage: 100, ReadInbox: 50, Unread: 4, UnreadMentions: 1, OrderTS: 39})
		got := findDialog(t, st, key)
		if got.TopMessage != 101 || got.OrderTS != 40 || got.Unread != 5 || got.UnreadMentions != 2 {
			t.Fatalf("older top page %d lowered counts or rewound provenance: %+v", i, got)
		}
	}
	// A genuinely advancing read can still reconcile a lower server top.
	put(Dialog{PeerKey: key, TopMessage: 100, ReadInbox: 101, Unread: 0, UnreadMentions: 0, OrderTS: 39})
	got := findDialog(t, st, key)
	if got.TopMessage != 100 || got.ReadInbox != 101 || got.Unread != 0 || got.UnreadMentions != 0 || got.OrderTS != 39 {
		t.Fatalf("advancing authoritative read/lower top blocked: %+v", got)
	}
	// A server page with a behind-cursor and the same top is not authoritative.
	put(Dialog{PeerKey: key, TopMessage: 100, ReadInbox: 50, Unread: 5, UnreadMentions: 2, OrderTS: 39})
	got = findDialog(t, st, key)
	if got.Unread != 0 || got.UnreadMentions != 0 || got.ReadInbox != 101 {
		t.Fatalf("behind-cursor same-top page resurrected counts: %+v", got)
	}
}
