package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"uno/internal/download"
	"uno/internal/store"
)

// Benign disposable local folders only; no worker or Telegram connection.
// Real route handlers and SQLite store exercise repeat queueing after a
// preference change, while a locally seeded fixture checkpoint stays put.
func TestVaultFolderCrossPlatformBulkAndFrozenPaths(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(t.TempDir(), "Chosen Folder A")
	b := filepath.Join(t.TempDir(), "Chosen Folder B")
	for _, p := range []string{a,b} {
		if err:=os.MkdirAll(p,0o700); err!=nil {t.Fatal(err)}
	}
	st,err:=store.Open(filepath.Join(dir,"vault.sqlite"))
	if err!=nil {t.Fatal(err)}
	defer st.Close()
	const peer="channel:5"
	const size=int64(2*download.PartSize)
	s:=&Server{st:st,dir:dir}
	pref:=func(ask bool,folder any) {
		t.Helper()
		raw,err:=json.Marshal(map[string]any{"always_ask":ask,"folder":folder})
		if err!=nil {t.Fatal(err)}
		if err=os.WriteFile(filepath.Join(dir,download.PreferencesFile),raw,0o600);err!=nil {t.Fatal(err)}
	}
	item:=func(id int) {
		t.Helper()
		if err:=st.PutVaultItem(store.VaultItem{PeerKey:peer,MsgID:id,SeriesKey:"fixture",Season:1,Episode:id,Quality:"576p",FileID:int64(10000+id),Size:size,Title:fmt.Sprintf("Episode %d",id)});err!=nil {t.Fatal(err)}
	}
	bulk:=func(method string,status int) {
		t.Helper()
		w:=httptest.NewRecorder()
		url:="/api/vault/bulk"
		body:="{\"peer\":\"channel:5\",\"series\":\"fixture\",\"season\":1,\"quality\":\"576p\"}"
		if method==http.MethodGet {url+="?peer=channel:5&series=fixture&season=1&quality=576p";body=""}
		s.handleVaultBulk(w,httptest.NewRequest(method,url,strings.NewReader(body)))
		if w.Code!=status {t.Fatalf("bulk %s: %d %s",method,w.Code,w.Body.String())}
	}
	single:=func(id,status int) {
		t.Helper()
		w:=httptest.NewRecorder()
		s.handleVaultDownload(w,httptest.NewRequest(http.MethodPost,"/api/vault/download",strings.NewReader(fmt.Sprintf("{\"peer\":\"channel:5\",\"msg_id\":%d,\"variant\":\"576p\",\"name\":\"Episode %d\"}",id,id))))
		if w.Code!=status {t.Fatalf("single %d: %d %s",id,w.Code,w.Body.String())}
	}
	rows:=func() map[int]store.Download {
		t.Helper()
		all,e:=st.Downloads();if e!=nil {t.Fatal(e)}
		got:=map[int]store.Download{}
		for _,r:=range all {got[r.MsgID]=r}
		return got
	}
	within:=func(r store.Download,root string) {t.Helper();if !strings.HasPrefix(r.Path,root+string(filepath.Separator)){t.Fatalf("row %d not in %q: %q",r.MsgID,root,r.Path)}}
	for i:=1;i<=3;i++ {item(i)}
	pref(true,a)
	bulk(http.MethodGet,200)
	if len(rows())!=0 {t.Fatal("preview queued")}
	bulk(http.MethodPost,200)
	old:=rows();if len(old)!=3 {t.Fatalf("initial rows %v",old)}
	for _,r:=range old {within(r,a)}
	claim,ok,err:=st.ClaimNextDownload(1)
	if err!=nil||!ok||claim.MsgID!=1 {t.Fatalf("claim %v %v %v",claim,ok,err)}
	partial:=bytes.Repeat([]byte{0x42},download.PartSize)
	if err=os.WriteFile(claim.Path,partial,0o600);err!=nil {t.Fatal(err)}
	digest:=sha256.Sum256(partial)
	cp:=store.DownloadCheckpoint{DocumentID:claim.FileID,Size:claim.Size,PartSize:download.PartSize,Prefix:int64(len(partial)),Digest:digest[:]}
	if err=st.SaveDownloadCheckpoint(claim,cp);err!=nil {t.Fatal(err)}
	if err=st.SetDownloadState(claim.ID,store.DownloadFailed,"fixture",0);err!=nil {t.Fatal(err)}
	// The Done flag is a stored fixture, not verification of a real transfer.
	doneBytes:=[]byte("local completed fixture")
	if err=os.WriteFile(old[2].Path,doneBytes,0o600);err!=nil {t.Fatal(err)}
	if err=st.SetDownloadState(old[2].ID,store.DownloadDone,"",0);err!=nil {t.Fatal(err)}
	pref(false,b)
	item(4)
	bulk(http.MethodPost,200)
	for i:=1;i<=3;i++ {single(i,200)}
	got:=rows();if len(got)!=4 {t.Fatalf("unexpected rows %v",got)}
	for i:=1;i<=3;i++ {
		if got[i].ID!=old[i].ID||got[i].Path!=old[i].Path||got[i].FileID!=old[i].FileID {
			t.Fatalf("row %d rebound: old=%+v new=%+v",i,old[i],got[i])
		}
	}
	if got[2].State!=store.DownloadDone||got[1].Offset!=cp.Prefix {t.Fatalf("state/offset changed: %+v",got)}
	for id,want:=range map[int][]byte{1:partial,2:doneBytes} {
		data,e:=os.ReadFile(old[id].Path);if e!=nil||!bytes.Equal(data,want) {t.Fatalf("fixture bytes changed id=%d err=%v",id,e)}
	}
	within(got[4],b)
	reclaim,ok,err:=st.ClaimNextDownload(2)
	if err!=nil||!ok||reclaim.ID!=claim.ID {t.Fatalf("reclaim %v %v %v",reclaim,ok,err)}
	restored,ok,err:=st.DownloadCheckpoint(reclaim)
	if err!=nil||!ok||restored.Prefix!=cp.Prefix||!bytes.Equal(restored.Digest,cp.Digest) {t.Fatalf("checkpoint changed %v %v %v",restored,ok,err)}
	pref(true,nil)
	item(5)
	single(5,200)
	within(rows()[5],filepath.Join(dir,"downloads"))
	item(6)
	pref(false,filepath.Join(t.TempDir(),"Missing Folder"))
	bulk(http.MethodGet,200)
	bulk(http.MethodPost,409)
	single(6,409)
	if len(rows())!=5 {t.Fatalf("unavailable folder queued rows: %+v",rows())}
	t.Log("actual route/SQLite positive: ask true bulk A; ask false bulk B, old queued/stored-done/checkpoint paths+bytes unchanged; reset single default; missing bulk/single refuse")
}
