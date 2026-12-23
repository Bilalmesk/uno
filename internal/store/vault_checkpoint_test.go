package store

import "testing"

func TestScanStateAndCursorConsistentAndReadErrorsVisible(t *testing.T) {
	st, err := Open(t.TempDir() + "/uno.db")
	if err != nil {
		t.Fatal(err)
	}
	const peer, key = "chat:9", "vault-scan-cursor:chat:9"
	state, raw, err := st.ScanStateAndCursor(peer, key)
	if err != nil || state.PeerKey != peer || state.WatermarkID != 0 || state.Complete || raw != "" {
		t.Fatalf("never scanned: state=%+v raw=%q err=%v", state, raw, err)
	}
	if err := st.PutKV(key, "15:0:20"); err != nil {
		t.Fatal(err)
	}
	state, raw, err = st.ScanStateAndCursor(peer, key)
	if err != nil || state.WatermarkID != 0 || raw != "15:0:20" {
		t.Fatalf("incomplete first scan: state=%+v raw=%q err=%v", state, raw, err)
	}
	if err := st.FinishVaultScan(peer, 20, 1, key); err != nil {
		t.Fatal(err)
	}
	state, raw, err = st.ScanStateAndCursor(peer, key)
	if err != nil || state.WatermarkID != 20 || !state.Complete || raw != "" {
		t.Fatalf("finished scan: state=%+v raw=%q err=%v", state, raw, err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := st.ScanStateOf(peer); err == nil {
		t.Fatal("DB failure was reported as never scanned")
	}
	if _, _, err := st.ScanStateAndCursor(peer, key); err == nil {
		t.Fatal("DB failure was reported as no checkpoint")
	}
}
