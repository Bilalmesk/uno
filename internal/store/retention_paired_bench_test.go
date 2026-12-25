package store

import (
	"fmt"
	"testing"
)

// Matched benchmark for the same optimized product, before and after the
// narrowly scoped retention correction. Use real store writes and a genuinely
// enabled, protection-allowed edit path; no simulated timings.
func BenchmarkRetentionPaired(b *testing.B) {
	for _, mode := range []string{"insert", "repeat", "edit", "page50"} {
		b.Run(mode, func(b *testing.B) {
			st := openPerf(b)
			if err := st.PutKV(KeepKey, `{"keep_deleted":true,"keep_edits":true}`); err != nil {
				b.Fatal(err)
			}
			m := Message{PeerKey: "user:9", SenderKey: "user:9", MsgID: 1, TS: 100, Text: "synthetic current", Noforwards: ProtectionAllowed}
			if mode == "repeat" || mode == "edit" {
				if err := st.UpsertMessage(m); err != nil {
					b.Fatal(err)
				}
			}
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				switch mode {
				case "insert":
					m.MsgID = i + 1
				case "edit":
					m.EditTS = int64(i + 1)
					m.Text = fmt.Sprintf("synthetic edition %d", i)
				case "page50":
					for j := 0; j < 50; j++ {
						m.MsgID = 50*i + j + 1
						if err := st.UpsertMessage(m); err != nil {
							b.Fatal(err)
						}
					}
					continue
				}
				if err := st.UpsertMessage(m); err != nil {
					b.Fatal(err)
				}
			}
			b.StopTimer()
			if mode == "edit" {
				row, err := st.GetMessage(m.PeerKey, m.MsgID)
				if err != nil || len(decodeEditHistory(row.EditHistory)) == 0 || row.Text != m.Text {
					b.Fatalf("enabled edit benchmark did not actually write versions: %v", err)
				}
			}
		})
	}
}
