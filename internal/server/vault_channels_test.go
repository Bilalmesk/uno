package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
)

func TestVaultChannelsRouteListsOnlyThisAccountsChannels(t *testing.T) {
	makeServer := func() (*Server, *store.Store) {
		t.Helper()
		dir := t.TempDir()
		st, err := store.Open(filepath.Join(dir, "channels.sqlite"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		// No manager/client: this must use only the registered local route.
		return New(config.Config{}, dir, st, nil, nil, nil), st
	}
	seed := func(st *store.Store) {
		t.Helper()
		for _, p := range []store.Peer{
			{Key: "channel:1", Kind: store.KindChannel, Title: "One"},
			{Key: "channel:2", Kind: store.KindChannel, Title: "Two"},
			{Key: "user:3", Kind: store.KindUser, Title: "A person"},
		} {
			if err := st.UpsertPeer(p); err != nil {
				t.Fatal(err)
			}
			// The chat list is what makes a peer a channel the account is in.
			if err := st.UpsertDialog(store.Dialog{PeerKey: p.Key}); err != nil {
				t.Fatal(err)
			}
		}
		if err := st.PutVaultItem(store.VaultItem{PeerKey: "channel:1", MsgID: 7, Quality: "1080p", Size: 1024}); err != nil {
			t.Fatal(err)
		}
		if err := st.FinishVaultScan("channel:1", 7, 1, "vault:scan:cursor:channel:1"); err != nil {
			t.Fatal(err)
		}
	}
	s, st := makeServer()
	// A second account's store: its channels must not appear in this one's list.
	_, otherStore := makeServer()
	seed(st)
	seed(otherStore)

	call := func(s *Server, method string) (*httptest.ResponseRecorder, []store.VaultChannel) {
		t.Helper()
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest(method, "/api/vault/channels", nil))
		var body struct {
			Channels []store.VaultChannel `json:"channels"`
		}
		if w.Code == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode %q: %v", w.Body.String(), err)
			}
		}
		return w, body.Channels
	}

	w, channels := call(s, http.MethodGet)
	if w.Code != http.StatusOK {
		t.Fatalf("GET: status %d, want 200: %s", w.Code, w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("account-local channel list must not be cached by the transport")
	}
	if len(channels) != 2 {
		t.Fatalf("got %d channels, want the two channels and no person: %+v", len(channels), channels)
	}
	if channels[0].PeerKey != "channel:1" || channels[0].IndexedPosts != 1 || !channels[0].ScanCompleted {
		t.Fatalf("scanned channel = %+v, want one post and a finished scan", channels[0])
	}
	if channels[1].PeerKey != "channel:2" || channels[1].ScanCompleted {
		t.Fatalf("unscanned channel = %+v, want no posts and no scan", channels[1])
	}
	for _, c := range channels {
		if c.PeerKey == "user:3" {
			t.Fatal("a person must not be listed as a channel")
		}
	}

	if w, _ := call(s, http.MethodPost); w.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST: status %d, want 405", w.Code)
	}
}
