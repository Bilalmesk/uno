package test

import (
	"database/sql"
	"path/filepath"
	"testing"

	"uno/internal/store"
)

// BenchmarkConversationCache isolates the store's page reads from rendering.
// Seed a temporary on-disk database in one statement, outside the timer.
func BenchmarkConversationCache(b *testing.B) {
	path := filepath.Join(b.TempDir(), "messages.db")
	cache, err := store.Open(path)
	if err != nil {
		b.Fatal(err)
	}
	defer cache.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`WITH RECURSIVE ids(n) AS (
        VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n < 100008
    ) INSERT INTO messages(peer_key,msg_id,sender_key,ts,text,media_kind,media_json,out)
      SELECT 'user:1',n,'user:1',1700000000+n,
        CASE WHEN n%2=0 THEN 'لقاء الفريق Friday 10 AM' ELSE 'Photo notes ' || n END,
        CASE n%24 WHEN 0 THEN 'photo' WHEN 1 THEN 'video' WHEN 2 THEN 'voice'
         WHEN 3 THEN 'round' WHEN 4 THEN 'file' WHEN 5 THEN 'sticker'
         WHEN 6 THEN 'page' WHEN 7 THEN 'gif' ELSE '' END,
        CASE WHEN n%24<8 THEN '{"w":320,"h":200,"duration":12}' ELSE '' END,
        n%4=0 FROM ids`); err != nil {
		b.Fatal(err)
	}
	for _, tc := range []struct {
		name         string
		first, count int
		read         func() ([]store.Message, error)
	}{
		{"Latest", 99959, 50, func() ([]store.Message, error) { return cache.Messages("user:1", 0, 50) }},
		{"Around", 49980, 41, func() ([]store.Message, error) { return cache.MessagesAround("user:1", 50000, 20) }},
		{"Older", 49950, 50, func() ([]store.Message, error) { return cache.Messages("user:1", 50000, 50) }},
		{"Newer", 50001, 50, func() ([]store.Message, error) { return cache.MessagesAfter("user:1", 50000, 50) }},
	} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				rows, err := tc.read()
				if err != nil || len(rows) != tc.count {
					b.Fatalf("read %d rows, expected %d, error %v", len(rows), tc.count, err)
				}
				for j, m := range rows {
					if m.PeerKey != "user:1" || m.MsgID != tc.first+j {
						b.Fatalf("row %d has %s/%d", j, m.PeerKey, m.MsgID)
					}
				}
			}
		})
	}
}
