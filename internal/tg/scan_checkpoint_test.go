package tg

import (
	"errors"
	"testing"

	"uno/internal/store"
)

func TestVaultCheckpointRequiresCommittedFloorAndValidBounds(t *testing.T) {
	st, err := store.Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := &Manager{st: st}
	const peer = "chat:9"
	key := scanCursorKey(peer)
	if err := st.FinishVaultScan(peer, 100, 1, key); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		raw  string
		want bool
	}{
		{"", false},
		{"150:99:200", false}, // previous floor: not safe to resume
		{"150:101:200", false},
		{"150:150:200", false},
		{"150:-1:200", false},
		{"150:100:149", false},
		{"0:100:200", false},
		{"2147483648:100:2147483648", false},
		{"150:100:200", true},
		{"101:100:101", true}, // final page written before atomic finish
	} {
		t.Run(c.raw, func(t *testing.T) {
			if err := st.PutKV(key, c.raw); err != nil {
				t.Fatal(err)
			}
			state, available, err := m.VaultScanStatus(peer)
			if err != nil || state.WatermarkID != 100 || available != c.want || m.HasScanCheckpoint(peer) != c.want {
				t.Fatalf("state=%+v available=%v want=%v err=%v", state, available, c.want, err)
			}
			if m.HasScanCheckpoint("chat:10") {
				t.Fatal("another peer inherited the checkpoint")
			}
		})
	}
	if err := st.FinishVaultScan(peer, 200, 1, key); err != nil {
		t.Fatal(err)
	}
	if m.HasScanCheckpoint(peer) {
		t.Fatal("finished scan still offered resume")
	}
	if err := st.PutKV(key, "250:200:300"); err != nil {
		t.Fatal(err)
	}
	oldScope := m.vaultScope()
	m.mu.Lock()
	m.vaultScanEpoch++
	m.mu.Unlock()
	// A scan whose work ended just before a new connection must not report
	// that connection's otherwise-valid cursor as the old scan's checkpoint.
	if _, available, err := m.vaultScanStatus(peer, oldScope); available || !errors.Is(err, ErrVaultScanRetired) {
		t.Fatalf("retired scan read replacement status: available=%v err=%v", available, err)
	}
	m.mu.Lock()
	m.logoutCleanup = 1
	m.mu.Unlock()
	if _, available, err := m.VaultScanStatus(peer); available || !errors.Is(err, ErrVaultScanRetired) {
		t.Fatalf("checkpoint during logout: available=%v err=%v", available, err)
	}
	if series, _, available, err := m.VaultCatalogue(peer); series != nil || available || !errors.Is(err, ErrVaultScanRetired) {
		t.Fatalf("catalogue during logout: series=%v available=%v err=%v", series, available, err)
	}
}
