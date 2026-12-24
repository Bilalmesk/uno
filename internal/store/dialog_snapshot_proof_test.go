package store

import (
	"context"
	"errors"
	"testing"
)

func TestDialogSnapshotProvenanceProof(t *testing.T) {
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

func TestDialogSnapshotOverflowProof(t *testing.T) {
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
