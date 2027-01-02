package server

import (
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"uno/internal/store"
)

func TestChatDocumentDownload(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "chat.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	m := store.Message{PeerKey: "user:5", MsgID: 7, MediaKind: "file", MediaJSON: `{"doc_id":9007199254740993,"name":"../setup.exe","size":100}`}
	if err = st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	s := &Server{st: st, dir: dir}
	call := func(action string, code int) {
		t.Helper()
		w := httptest.NewRecorder()
		s.handleDocument(w, httptest.NewRequest("POST", "/api/document", strings.NewReader(`{"peer":"user:5","msg_id":7,"job":1,"action":"`+action+`"}`)))
		if w.Code != code {
			t.Fatalf("status %d: %s", w.Code, w.Body)
		}
	}
	call("download", 200)
	call("download", 200)
	jobs, err := st.Downloads()
	if err != nil || len(jobs) != 1 || jobs[0].FileID != 9007199254740993 || filepath.Base(jobs[0].Path) != "setup.exe.part" {
		t.Fatalf("%+v %v", jobs, err)
	}
	call("open", 409)
	m.Noforwards = store.ProtectionProtected
	if err = st.UpsertMessage(m); err != nil {
		t.Fatal(err)
	}
	call("download", 404)
}
