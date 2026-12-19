package tg

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gotd/td/tg"

	"uno/internal/config"
	"uno/internal/store"
)

func TestForwardOriginFromTelegramThroughCache(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(dir, config.Config{}, st, nil)
	const dest = "chat:9"
	const body = "🏆 جدول\n\n• الأحد 12:30\nFinal score: 2–1"
	msg := &tg.Message{ID: 42, Date: 1700000000, PeerID: &tg.PeerChat{ChatID: 9}, FromID: &tg.PeerUser{UserID: 3}, Message: body}
	origin := store.Peer{Key: "channel:88", Kind: "channel", ID: 88, Title: "Evening News", Phone: "not-for-ui", AccessHash: 12345678}
	if err := st.UpsertPeer(origin); err != nil {
		t.Fatal(err)
	}
	check := func(got store.Message, key, name string) {
		t.Helper()
		raw, _ := json.Marshal(got)
		var fields map[string]any
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		k, _ := fields["forward_key"].(string)
		n, _ := fields["forward_name"].(string)
		if k != key || n != name || got.SenderKey != "user:3" || got.Text != body || strings.Contains(string(raw), "not-for-ui") || strings.Contains(string(raw), "12345678") {
			t.Fatalf("wrong origin or body: %s", raw)
		}
	}
	check(m.cacheMessage(dest, msg), "", "")
	msg.SetFwdFrom(tg.MessageFwdHeader{Date: 1699000000, FromID: &tg.PeerChannel{ChannelID: 88}, ChannelPost: 12, PostAuthor: "Not the source"})
	check(m.cacheMessage(dest, msg), origin.Key, origin.Title)
	origin.Title = "News Desk"
	if err := st.UpsertPeer(origin); err != nil {
		t.Fatal(err)
	}
	for _, read := range []func() ([]store.Message, error){
		func() ([]store.Message, error) { return st.Messages(dest, 0, 50) },
		func() ([]store.Message, error) { return st.MessagesAround(dest, msg.ID, 20) },
	} {
		rows, err := read()
		if err != nil || len(rows) != 1 {
			t.Fatalf("read: %v (%d)", err, len(rows))
		}
		check(rows[0], origin.Key, origin.Title)
	}
	// Saved Messages may name an intermediate sender. Never turn it into
	// a link or substitute it for the privacy-protected original author.
	msg.SetFwdFrom(tg.MessageFwdHeader{Date: 1699000000, FromName: "<Guest>", SavedFromPeer: &tg.PeerChannel{ChannelID: 88}, SavedFromID: &tg.PeerUser{UserID: 6}, SavedFromName: "Not the origin"})
	check(m.cacheMessage(dest, msg), "", "<Guest>")
	partial := &tg.Message{ID: msg.ID, Date: msg.Date, FromID: msg.FromID, Message: body}
	m.cacheMessage(dest, partial)
	got, err := st.GetMessage(dest, msg.ID)
	if err != nil {
		t.Fatal(err)
	}
	check(got, "", "<Guest>")
	for _, f := range []tg.MessageFwdHeader{{Imported: true, FromName: "Archive"}, {PsaType: "notice", FromName: "Announcement"}, {SavedFromName: "Not the source"}} {
		msg.SetFwdFrom(f)
		check(m.messageForCache(dest, msg), "", "")
	}
}

func TestForwardWithoutVisibleSource(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := New(dir, config.Config{}, st, nil)
	const dest = "chat:9"
	msg := &tg.Message{ID: 42, Date: 1700000000, Message: "Private source"}
	for _, f := range []tg.MessageFwdHeader{{Imported: true}, {PsaType: "notice"}} {
		msg.SetFwdFrom(f)
		if m.messageForCache(dest, msg).Forwarded {
			t.Fatal("import or PSA marked as forwarded")
		}
	}
	msg.SetFwdFrom(tg.MessageFwdHeader{Date: 1699000000, SavedFromName: "Intermediate"})
	got := m.cacheMessage(dest, msg)
	if !got.Forwarded || got.ForwardName != "" || got.ForwardKey != "" {
		t.Fatalf("unexpected live forward: %+v", got)
	}
	for _, read := range []func() ([]store.Message, error){
		func() ([]store.Message, error) { return st.Messages(dest, 0, 50) },
		func() ([]store.Message, error) { return st.MessagesAround(dest, msg.ID, 20) },
		func() ([]store.Message, error) { return st.MessagesAfter(dest, msg.ID-1, 50) },
	} {
		rows, err := read()
		if err != nil || len(rows) != 1 || !rows[0].Forwarded || rows[0].ForwardName != "" || rows[0].ForwardKey != "" {
			t.Fatalf("cached forward: %+v, %v", rows, err)
		}
	}
}
