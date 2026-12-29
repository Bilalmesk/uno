package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"

	"uno/internal/config"
	"uno/internal/store"
)

// Separate synthetic stores deliberately reuse one numeric peer with different
// titles, counts, and scan states. A result from the other server cannot pass.
func TestDot33VaultChannelsDistinctStores(t *testing.T) {
	makeServer := func(label, unique string, size int64, scanned bool) (*Server, *store.Store) {
		t.Helper()
		dir := t.TempDir()
		st, err := store.Open(filepath.Join(dir, "distinct.sqlite"))
		if err != nil { t.Fatal(err) }
		t.Cleanup(func() { _ = st.Close() })
		for _, p := range []store.Peer{
			{Key:"channel:7", Kind:store.KindChannel, Title:label, Username:label},
			{Key:unique, Kind:store.KindChannel, Title:label+"-unique"},
		} {
			if err := st.UpsertPeer(p); err != nil { t.Fatal(err) }
			if err := st.UpsertDialog(store.Dialog{PeerKey:p.Key}); err != nil { t.Fatal(err) }
		}
		if err := st.PutVaultItem(store.VaultItem{PeerKey:"channel:7",MsgID:10,Quality:"1080p",Size:size}); err != nil { t.Fatal(err) }
		if scanned {
			if err := st.PutVaultItem(store.VaultItem{PeerKey:"channel:7",MsgID:11,Quality:"720p",Size:0}); err != nil { t.Fatal(err) }
			if err := st.FinishVaultScan("channel:7",11,2,"vault:scan:cursor:channel:7"); err != nil { t.Fatal(err) }
		}
		return New(config.Config{},dir,st,nil,nil,nil),st
	}
	a, sa := makeServer("DUMMY-A","channel:81",1234,true)
	b, sb := makeServer("DUMMY-B","channel:82",5678,false)
	read := func(s *Server) map[string]store.VaultChannel {
		t.Helper()
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w,httptest.NewRequest(http.MethodGet,"/api/vault/channels",nil))
		if w.Code != http.StatusOK || w.Header().Get("Cache-Control")!="no-store" {
			t.Fatalf("status=%d cache=%q body=%s",w.Code,w.Header().Get("Cache-Control"),w.Body)
		}
		var body struct { Channels []store.VaultChannel `json:"channels"` }
		if err:=json.Unmarshal(w.Body.Bytes(),&body); err!=nil {t.Fatal(err)}
		m:=map[string]store.VaultChannel{}
		for _, row:=range body.Channels {
			if _, exists:=m[row.PeerKey];exists { t.Fatalf("duplicate peer %s",row.PeerKey) }
			m[row.PeerKey]=row
		}
		if len(m)!=2 {t.Fatalf("expected exactly two local rows, got %+v",m)}
		return m
	}
	firstA, firstB := read(a),read(b)
	check:=func(m map[string]store.VaultChannel,label,own,foreign string,size int64,scanned bool,posts,unknown int64){
		t.Helper()
		row:=m["channel:7"]
		if row.Title!=label || row.Username!=label || row.KnownBytes!=size || row.ScanCompleted!=scanned ||
			row.IndexedPosts!=posts || row.IndexedVariants!=posts || row.UnknownSizeVariants!=unknown ||
			(scanned && row.ScannedAt<=0) || (!scanned && row.ScannedAt!=0) {
			t.Fatalf("wrong account's shared numeric peer: %+v",row)
		}
		if _,ok:=m[own];!ok { t.Fatalf("own row absent: %+v",m) }
		if _,ok:=m[foreign];ok { t.Fatalf("foreign row admitted: %+v",m) }
	}
	check(firstA,"DUMMY-A","channel:81","channel:82",1234,true,2,1)
	check(firstB,"DUMMY-B","channel:82","channel:81",5678,false,1,0)
	if !reflect.DeepEqual(firstA,read(a)) || !reflect.DeepEqual(firstB,read(b)) { t.Fatal("repeated alternating reads changed a local snapshot") }
	for _, st:=range []*store.Store{sa,sb} {
		rows,err:=st.VaultChannels()
		if err!=nil || len(rows)!=2 {t.Fatalf("read changed store: %+v %v",rows,err)}
	}
}
