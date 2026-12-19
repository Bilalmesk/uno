package server

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
	"uno/internal/tg"
)

// The page names the picture it is showing when it asks for the full image. If
// the message now holds a different one, the request must fail rather than hand
// back the bytes of the photo it replaced: showing the old picture under a new
// caption is the bug the revision exists to stop.
func TestMediaBase64RefusesAStalePhotoRevision(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "db.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	hub := tg.NewHub()
	mgr := tg.New(dir, config.Config{}, st, hub)
	s := New(config.Config{}, dir, st, mgr, hub, nil)

	const peer = "user:4"
	const id = 7
	if err := st.UpsertMessage(store.Message{PeerKey: peer, MsgID: id, SenderKey: peer,
		MediaKind: "photo", MediaJSON: `{"kind":"photo","photo_id":4100,"thumb_type":"m","preview_type":"m"}`}); err != nil {
		t.Fatal(err)
	}
	// The revision is derived from the media, so read it back the way the page
	// does rather than computing it here and testing the arithmetic twice.
	msg, err := st.GetMessage(peer, id)
	if err != nil || msg.PhotoRevision == "" {
		t.Fatalf("the cached photo has no revision: %q %v", msg.PhotoRevision, err)
	}
	cached := filepath.Join(dir, "photo.jpg")
	if err := os.WriteFile(cached, []byte("the picture this revision names"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := st.SetMediaPath(peer+":7:thumb:"+msg.PhotoRevision, cached, "image/jpeg", 33); err != nil {
		t.Fatal(err)
	}

	ask := func(rev string) (int, string) {
		target := "/api/media-b64?peer=" + peer + "&id=7&thumb=1"
		if rev != "" {
			target += "&rev=" + rev
		}
		r := httptest.NewRecorder()
		s.mux.ServeHTTP(r, httptest.NewRequest("GET", target, nil))
		return r.Code, r.Body.String()
	}

	if code, body := ask(msg.PhotoRevision); code != 200 {
		t.Fatalf("the current revision was refused: %d %s", code, body)
	}
	if code, _ := ask("00000000000000000000000000000000"); code == 200 {
		t.Fatal("a stale revision was served the photo it names, not the one on the message")
	}
	// A caller that names no revision still gets the current picture, which is
	// what every existing caller does.
	if code, body := ask(""); code != 200 {
		t.Fatalf("a request with no revision was refused: %d %s", code, body)
	}
}
