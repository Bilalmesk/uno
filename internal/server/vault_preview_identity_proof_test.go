package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"uno/internal/bulkplan"
	"uno/internal/download"
	"uno/internal/store"
)

// All rows and bytes are synthetic, inside t.TempDir. Only GET and the
// existing store APIs are used; no network, worker or actual download.
func TestVaultPreviewExactIdentityAndRecordedProgress(t *testing.T) {
	const peer="channel:5"
	const variant="576p"
	const size=int64(2*download.PartSize)
	const prefix=int64(download.PartSize)
	for _,tc:=range []struct{
		name string
		oldID,newID,oldSize,newSize,offset int64
		state string
		checkpoint bool
		wantSaved,wantPartial bool
		wantDone,wantBytes int64
		wantUnavailable bool
	}{
		{"matching durable partial",100,100,size,size,prefix,store.DownloadRunning,true,false,true,prefix,size-prefix,false},
		{"matching stored done",100,100,size,size,size,store.DownloadDone,false,true,false,0,0,false},
		{"same post changed file partial",100,101,size,size,prefix,store.DownloadRunning,true,false,false,0,size,false},
		{"same file changed size partial",100,100,size,size+prefix,prefix,store.DownloadRunning,true,false,false,0,size+prefix,false},
		{"same post changed file done",100,101,size,size,size,store.DownloadDone,false,false,false,0,size,false},
		{"same file changed size done",100,100,size,size+prefix,size,store.DownloadDone,false,false,false,0,size+prefix,false},
		{"offset exceeds indexed size",100,100,size,size,size+prefix,store.DownloadPaused,false,false,false,0,size,false},
		{"zero offset",100,100,size,size,0,store.DownloadPaused,false,false,false,0,size,false},
		{"offset without checkpoint",100,100,size,size,prefix,store.DownloadPaused,false,false,false,0,size,false},
		{"indexed file unavailable",100,0,size,0,size,store.DownloadDone,false,false,false,0,0,true},
	}{
		t.Run(tc.name,func(t *testing.T){
			dir:=t.TempDir()
			st,err:=store.Open(filepath.Join(dir,"vault.sqlite"))
			if err!=nil{t.Fatal(err)}
			defer st.Close()
			path:=filepath.Join(dir,"original.part")
			fixture:=[]byte("local original fixture")
			if tc.checkpoint {fixture=bytes.Repeat([]byte{0x5a},download.PartSize)}
			if err=os.WriteFile(path,fixture,0o600);err!=nil{t.Fatal(err)}
			id,err:=st.EnqueueDownload(store.Download{MediaID:MediaID(peer,12),PeerKey:peer,MsgID:12,Variant:variant,FileID:tc.oldID,Size:tc.oldSize,Path:path,State:store.DownloadQueued})
			if err!=nil{t.Fatal(err)}
			var claim store.Download
			if tc.checkpoint{
				var ok bool
				claim,ok,err=st.ClaimNextDownload(1)
				if err!=nil||!ok||claim.ID!=id{t.Fatalf("claim %+v %v %v",claim,ok,err)}
				digest:=sha256.Sum256(fixture)
				cp:=store.DownloadCheckpoint{DocumentID:tc.oldID,Size:tc.oldSize,PartSize:download.PartSize,Prefix:tc.offset,Digest:digest[:]}
				if err=st.SaveDownloadCheckpoint(claim,cp);err!=nil{t.Fatal(err)}
			}else{
				if err=st.SetDownloadProgress(id,tc.offset);err!=nil{t.Fatal(err)}
				if err=st.SetDownloadState(id,tc.state,"",0);err!=nil{t.Fatal(err)}
			}
			if err=st.PutVaultItem(store.VaultItem{PeerKey:peer,MsgID:12,SeriesKey:"fixture",Season:1,Episode:1,Quality:variant,FileID:tc.newID,Size:tc.newSize,Title:"Episode"});err!=nil{t.Fatal(err)}
			before,err:=st.Downloads()
			if err!=nil{t.Fatal(err)}
			s:=&Server{st:st,dir:dir}
			var preview struct{
				Episodes []bulkplan.Line `json:"episodes"`
				Bytes int64 `json:"bytes"`
				ToQueue int `json:"to_queue"`
				Partial int `json:"partial"`
			}
			for i:=0;i<2;i++{
				w:=httptest.NewRecorder()
				s.handleVaultBulk(w,httptest.NewRequest(http.MethodGet,"/api/vault/bulk?peer=channel:5&series=fixture&season=1&quality=576p",nil))
				if w.Code!=200{t.Fatalf("GET: %d %s",w.Code,w.Body.String())}
				if err=json.Unmarshal(w.Body.Bytes(),&preview);err!=nil{t.Fatal(err)}
			}
			after,err:=st.Downloads()
			if err!=nil||!reflect.DeepEqual(before,after){t.Fatalf("GET changed queue: before=%+v after=%+v err=%v",before,after,err)}
			got,err:=os.ReadFile(path)
			if err!=nil||!bytes.Equal(got,fixture){t.Fatalf("GET changed original bytes: %v",err)}
			if tc.checkpoint{
				cp,ok,err:=st.DownloadCheckpoint(claim)
				digest:=sha256.Sum256(fixture)
				if err!=nil||!ok||cp.Prefix!=tc.offset||!bytes.Equal(cp.Digest,digest[:]){t.Fatalf("GET changed checkpoint %+v %v %v",cp,ok,err)}
			}
			if len(preview.Episodes)!=1{t.Fatalf("unexpected preview %+v",preview)}
			line:=preview.Episodes[0]
			t.Logf("old identity=%d/%d new=%d/%d stored offset=%d state=%s, preview saved=%v partial=%v done=%d bytes=%d queue=%d unavailable=%v; GET queue+original+checkpoint unchanged",tc.oldID,tc.oldSize,tc.newID,tc.newSize,tc.offset,tc.state,line.Saved,line.Partial,line.Done,preview.Bytes,preview.ToQueue,line.Unavailable)
			if line.Saved!=tc.wantSaved||line.Partial!=tc.wantPartial||line.Done!=tc.wantDone||line.Unavailable!=tc.wantUnavailable||preview.Bytes!=tc.wantBytes{
				t.Fatalf("preview credited incompatible or unverified progress: %+v bytes=%d",line,preview.Bytes)
			}
		})
	}
}
