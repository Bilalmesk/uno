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
	"reflect"
	"strings"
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
		wantConflict bool
	}{
		{"matching durable partial",100,100,size,size,prefix,store.DownloadRunning,true,false,true,prefix,size-prefix,false,false},
		{"matching stored done",100,100,size,size,size,store.DownloadDone,false,true,false,0,0,false,false},
		{"same post changed file partial",100,101,size,size,prefix,store.DownloadRunning,true,false,false,0,0,false,true},
		{"same file changed size partial",100,100,size,size+prefix,prefix,store.DownloadRunning,true,false,false,0,0,false,true},
		{"same post changed file done",100,101,size,size,size,store.DownloadDone,false,false,false,0,0,false,true},
		{"same file changed size done",100,100,size,size+prefix,size,store.DownloadDone,false,false,false,0,0,false,true},
		{"offset exceeds indexed size",100,100,size,size,size+prefix,store.DownloadPaused,false,false,false,0,0,false,true},
		{"zero offset",100,100,size,size,0,store.DownloadPaused,false,false,false,0,size,false,false},
		{"offset without checkpoint",100,100,size,size,prefix,store.DownloadPaused,false,false,false,0,0,false,true},
		{"indexed file unavailable",100,0,size,0,size,store.DownloadDone,false,false,false,0,0,true,false},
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
			t.Logf("old identity=%d/%d new=%d/%d stored offset=%d state=%s, preview saved=%v partial=%v done=%d bytes=%d queue=%d unavailable=%v conflict=%v; GET queue+original+checkpoint unchanged",tc.oldID,tc.oldSize,tc.newID,tc.newSize,tc.offset,tc.state,line.Saved,line.Partial,line.Done,preview.Bytes,preview.ToQueue,line.Unavailable,line.Conflict)
			if line.Saved!=tc.wantSaved||line.Partial!=tc.wantPartial||line.Done!=tc.wantDone||line.Unavailable!=tc.wantUnavailable||line.Conflict!=tc.wantConflict||preview.Bytes!=tc.wantBytes{
				t.Fatalf("preview credited incompatible or unverified progress: %+v bytes=%d",line,preview.Bytes)
			}
		})
	}
}

// Two posts have the same unverified parser title, season, episode and
// quality, but distinct file identities and sizes. Neither has a verified
// provider/kind match nor an explicit duplicate confirmation.
func TestVaultBulkPreservesUnconfirmedDistinctProductions(t *testing.T) {
	dir:=t.TempDir()
	st,err:=store.Open(filepath.Join(dir,"vault.sqlite"))
	if err!=nil{t.Fatal(err)}
	defer st.Close()
	for _,it:=range []store.VaultItem{
		{PeerKey:"channel:5",MsgID:12,SeriesKey:"same-title",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:100,Size:1000},
		{PeerKey:"channel:5",MsgID:13,SeriesKey:"same-title",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:101,Size:2000},
	}{
		if err=st.PutVaultItem(it);err!=nil{t.Fatal(err)}
	}
	s:=&Server{st:st,dir:dir}
	w:=httptest.NewRecorder()
	s.handleVaultBulk(w,httptest.NewRequest(http.MethodGet,"/api/vault/bulk?peer=channel:5&series=same-title&season=1&quality=576p",nil))
	if w.Code!=200{t.Fatalf("GET %d %s",w.Code,w.Body.String())}
	var preview struct{Episodes []bulkplan.Line; Bytes int64; Duplicates int; Choices int; ToQueue int `json:"to_queue"`}
	if err=json.Unmarshal(w.Body.Bytes(),&preview);err!=nil{t.Fatal(err)}
	before,err:=st.Downloads()
	if err!=nil||len(before)!=0{t.Fatalf("GET wrote queue %+v %v",before,err)}
	// The POST is local queue creation only; no worker or transfer exists.
	w=httptest.NewRecorder()
	s.handleVaultBulk(w,httptest.NewRequest(http.MethodPost,"/api/vault/bulk",strings.NewReader(`{"peer":"channel:5","series":"same-title","season":1,"quality":"576p"}`)))
	if w.Code!=200{t.Fatalf("POST %d %s",w.Code,w.Body.String())}
	rows,err:=st.Downloads()
	if err!=nil{t.Fatal(err)}
	t.Logf("unconfirmed file IDs 100/101; GET %+v; POST %s; queue %+v",preview,w.Body.String(),rows)
	index,err:=st.VaultItems("channel:5")
	if err!=nil||len(index)!=2{t.Fatalf("original index changed %+v %v",index,err)}
	if len(preview.Episodes)!=2||preview.Bytes!=0||preview.Duplicates!=0||preview.Choices!=2||preview.ToQueue!=0||len(rows)!=0||!preview.Episodes[0].Choice||!preview.Episodes[1].Choice{
		t.Fatalf("distinct file choices incorrectly priced or queued")
	}
}

// A nonempty, structurally valid recorded checkpoint is not proof it
// belongs to the row's claimed document and current prefix. No real data.
func TestVaultPreviewCheckpointMustDescribeExactRecordedRow(t *testing.T) {
	dir:=t.TempDir()
	st,err:=store.Open(filepath.Join(dir,"vault.sqlite"))
	if err!=nil{t.Fatal(err)}
	defer st.Close()
	const size=int64(2*download.PartSize)
	const prefix=int64(download.PartSize)
	path:=filepath.Join(dir,"old.part")
	data:=bytes.Repeat([]byte{5},download.PartSize)
	if err=os.WriteFile(path,data,0o600);err!=nil{t.Fatal(err)}
	id,err:=st.EnqueueDownload(store.Download{MediaID:MediaID("channel:5",12),PeerKey:"channel:5",MsgID:12,Variant:"576p",FileID:100,Size:size,Path:path})
	if err!=nil{t.Fatal(err)}
	claim,ok,err:=st.ClaimNextDownload(1)
	if err!=nil||!ok||claim.ID!=id{t.Fatalf("claim %+v %v %v",claim,ok,err)}
	digest:=sha256.Sum256(data)
	// Simulate inconsistent historical checkpoint metadata solely through
	// the store fixture API; the actual worker would refuse it.
	cp:=store.DownloadCheckpoint{DocumentID:99,Size:size,PartSize:download.PartSize,Prefix:prefix,Digest:digest[:]}
	if err=st.SaveDownloadCheckpoint(claim,cp);err!=nil{t.Fatal(err)}
	if err=st.PutVaultItem(store.VaultItem{PeerKey:"channel:5",MsgID:12,SeriesKey:"fixture",Season:1,Episode:1,Quality:"576p",FileID:100,Size:size,Title:"Episode"});err!=nil{t.Fatal(err)}
	before,err:=st.Downloads();if err!=nil{t.Fatal(err)}
	s:=&Server{st:st,dir:dir}
	w:=httptest.NewRecorder()
	s.handleVaultBulk(w,httptest.NewRequest(http.MethodGet,"/api/vault/bulk?peer=channel:5&series=fixture&season=1&quality=576p",nil))
	var p struct{Episodes []bulkplan.Line;Bytes int64}
	if w.Code!=200||json.Unmarshal(w.Body.Bytes(),&p)!=nil||len(p.Episodes)!=1{t.Fatalf("GET %d %s",w.Code,w.Body.String())}
	after,err:=st.Downloads()
	if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("GET changed queue")}
	t.Logf("row document100, checkpoint document99: %s",w.Body.String())
	if p.Episodes[0].Partial||p.Episodes[0].Done>0||!p.Episodes[0].Conflict{t.Fatal("checkpoint presence miscredited incompatible recorded metadata")}
 w=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodPost,"/api/vault/bulk",strings.NewReader(`{"peer":"channel:5","series":"fixture","season":1,"quality":"576p"}`)));var posted struct{Episodes []bulkplan.Line;Bytes int64;Queued int};if w.Code!=200||json.Unmarshal(w.Body.Bytes(),&posted)!=nil||len(posted.Episodes)!=1||!posted.Episodes[0].Conflict||posted.Bytes!=0{t.Fatalf("conflict priced in POST: %s",w.Body.String())};t.Logf("same-row conflict POST: %s",w.Body.String());rows,e:=st.Downloads();if e!=nil||len(rows)!=1||rows[0].Path!=path||rows[0].CheckpointDocID!=99||rows[0].CheckpointPrefix!=prefix{t.Fatalf("original checkpoint or path changed: %+v %v",rows,e)};got,e:=os.ReadFile(path);if e!=nil||!bytes.Equal(got,data){t.Fatal("original bytes changed")}
}

func TestVaultBulkDoesNotReportProtectedOldRowAsReplacementQueued(t *testing.T) {
	dir:=t.TempDir()
	st,err:=store.Open(filepath.Join(dir,"vault.sqlite"))
	if err!=nil{t.Fatal(err)}
	defer st.Close()
	const size=int64(2*download.PartSize)
	path:=filepath.Join(dir,"old.part")
	data:=bytes.Repeat([]byte{8},download.PartSize)
	if err=os.WriteFile(path,data,0o600);err!=nil{t.Fatal(err)}
	id,err:=st.EnqueueDownload(store.Download{MediaID:MediaID("channel:5",12),PeerKey:"channel:5",MsgID:12,Variant:"576p",FileID:100,Size:size,Path:path})
	if err!=nil{t.Fatal(err)}
	claim,ok,err:=st.ClaimNextDownload(1)
	if err!=nil||!ok||claim.ID!=id{t.Fatalf("claim %+v %v %v",claim,ok,err)}
	digest:=sha256.Sum256(data)
	if err=st.SaveDownloadCheckpoint(claim,store.DownloadCheckpoint{DocumentID:100,Size:size,PartSize:download.PartSize,Prefix:int64(len(data)),Digest:digest[:]});err!=nil{t.Fatal(err)}
	if err=st.PutVaultItem(store.VaultItem{PeerKey:"channel:5",MsgID:12,SeriesKey:"fixture",Season:1,Episode:1,Quality:"576p",FileID:101,Size:size,Title:"Episode"});err!=nil{t.Fatal(err)}
	before,err:=st.Downloads();if err!=nil{t.Fatal(err)}
	s:=&Server{st:st,dir:dir}
	w:=httptest.NewRecorder()
	s.handleVaultBulk(w,httptest.NewRequest(http.MethodPost,"/api/vault/bulk",strings.NewReader(`{"peer":"channel:5","series":"fixture","season":1,"quality":"576p"}`)))
	var p struct{Episodes []bulkplan.Line;Queued int;Bytes int64}
	if w.Code!=200||json.Unmarshal(w.Body.Bytes(),&p)!=nil||len(p.Episodes)!=1{t.Fatalf("POST %d %s",w.Code,w.Body.String())}
	after,err:=st.Downloads()
	if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("protected old row altered")}
	got,err:=os.ReadFile(path);if err!=nil||!bytes.Equal(got,data){t.Fatal("protected old bytes altered")}
	t.Logf("old row remains document100, indexed document101, POST response %s",w.Body.String())
	if p.Queued!=0||p.Episodes[0].Queued!=0||p.Bytes!=0{t.Fatal("POST claims a replacement was queued, but protected row was not replaced")}
}

func TestVaultExactRepostAndPriorSavedIndependent(t *testing.T) {
 for _,savedMsg:=range []int{0,12,13}{
  already:=savedMsg!=0;
  t.Run(fmt.Sprint(savedMsg),func(t *testing.T){
   dir:=t.TempDir();st,err:=store.Open(filepath.Join(dir,"vault.sqlite"));if err!=nil{t.Fatal(err)};defer st.Close()
   for _,id:=range []int{12,13}{if err=st.PutVaultItem(store.VaultItem{PeerKey:"channel:5",MsgID:id,SeriesKey:"same-title",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:100,Size:1000});err!=nil{t.Fatal(err)}}
   if already {if e:=os.WriteFile(filepath.Join(dir,"saved"),bytes.Repeat([]byte{0x44},1000),0o600);e!=nil{t.Fatal(e)};id,e:=st.EnqueueDownload(store.Download{MediaID:MediaID("channel:5",savedMsg),PeerKey:"channel:5",MsgID:savedMsg,Variant:"576p",FileID:100,Size:1000,Path:filepath.Join(dir,"saved")});if e!=nil{t.Fatal(e)};if e=st.SetDownloadState(id,store.DownloadDone,"",0);e!=nil{t.Fatal(e)}}
   s:=&Server{st:st,dir:dir};w:=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodGet,"/api/vault/bulk?peer=channel:5&series=same-title&season=1&quality=576p",nil))
   var p struct{Episodes []bulkplan.Line;Bytes int64;Duplicates int;ToQueue int `json:"to_queue"`};if w.Code!=200||json.Unmarshal(w.Body.Bytes(),&p)!=nil||len(p.Episodes)!=1||p.Duplicates!=1{t.Fatalf("GET %d %s",w.Code,w.Body.String())}
   t.Logf("exact repost old saved=%t: %s",already,w.Body.String())
   if !already {if p.Bytes!=1000||p.ToQueue!=1{t.Fatal("same file should queue once")};w=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodPost,"/api/vault/bulk",strings.NewReader(`{"peer":"channel:5","series":"same-title","season":1,"quality":"576p"}`)));rows,e:=st.Downloads();if w.Code!=200||e!=nil||len(rows)!=1||rows[0].FileID!=100{t.Fatalf("POST %s %+v %v",w.Body.String(),rows,e)}} else {if p.ToQueue!=0||p.Bytes!=0||!p.Episodes[0].Saved||p.Episodes[0].MsgID!=savedMsg{t.Fatal("same file already saved at another repost is priced again")};before,e:=st.Downloads();if e!=nil{t.Fatal(e)};w=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodPost,"/api/vault/bulk",strings.NewReader(`{"peer":"channel:5","series":"same-title","season":1,"quality":"576p"}`)));after,e:=st.Downloads();if w.Code!=200||e!=nil||!reflect.DeepEqual(before,after){t.Fatalf("saved POST changed queue %s",w.Body.String())};data,e:=os.ReadFile(filepath.Join(dir,"saved"));if e!=nil||!bytes.Equal(data,bytes.Repeat([]byte{0x44},1000)){t.Fatal("saved bytes changed")}}
  })
 }
}

func TestVaultExactRepostCheckpointPreferenceIndependent(t *testing.T) {
 for _,claimMsg:=range []int{12,13}{
  t.Run(fmt.Sprint(claimMsg),func(t *testing.T){
   dir:=t.TempDir();st,err:=store.Open(filepath.Join(dir,"vault.sqlite"));if err!=nil{t.Fatal(err)};defer st.Close()
   const size=int64(2*download.PartSize)
   const prefix=int64(download.PartSize)
   for _,id:=range []int{12,13}{if err=st.PutVaultItem(store.VaultItem{PeerKey:"channel:5",MsgID:id,SeriesKey:"same-title",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:100,Size:size});err!=nil{t.Fatal(err)}}
   path:=filepath.Join(dir,"fixture.part");data:=bytes.Repeat([]byte{0x7a},download.PartSize);if err=os.WriteFile(path,data,0o600);err!=nil{t.Fatal(err)}
   id,err:=st.EnqueueDownload(store.Download{MediaID:MediaID("channel:5",claimMsg),PeerKey:"channel:5",MsgID:claimMsg,Variant:"576p",FileID:100,Size:size,Path:path});if err!=nil{t.Fatal(err)}
   claim,ok,err:=st.ClaimNextDownload(1);if err!=nil||!ok||claim.ID!=id{t.Fatalf("claim %+v %t %v",claim,ok,err)}
   digest:=sha256.Sum256(data);if err=st.SaveDownloadCheckpoint(claim,store.DownloadCheckpoint{DocumentID:100,Size:size,PartSize:download.PartSize,Prefix:prefix,Digest:digest[:]});err!=nil{t.Fatal(err)}
   before,err:=st.Downloads();if err!=nil{t.Fatal(err)}
   s:=&Server{st:st,dir:dir};w:=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodGet,"/api/vault/bulk?peer=channel:5&series=same-title&season=1&quality=576p",nil))
   var p struct{Episodes []bulkplan.Line;Bytes int64;Duplicates int;ToQueue int `json:"to_queue"`};if w.Code!=200||json.Unmarshal(w.Body.Bytes(),&p)!=nil||len(p.Episodes)!=1||p.Duplicates!=1{t.Fatalf("GET %d %s",w.Code,w.Body.String())}
   after,err:=st.Downloads();if err!=nil||!reflect.DeepEqual(before,after){t.Fatal("queue changed")}
   got,err:=os.ReadFile(path);if err!=nil||!bytes.Equal(got,data){t.Fatal("fixture changed")}
   t.Logf("exact repost matching checkpoint msg=%d, GET %s; original bytes/queue unchanged",claimMsg,w.Body.String())
   if p.Bytes!=size-prefix||!p.Episodes[0].Partial||p.Episodes[0].Done!=prefix||p.Episodes[0].MsgID!=claimMsg {t.Fatal("exact repost prior matching checkpoint ignored")}
  })
 }
}

func TestVaultUnknownIdentityIndependent(t *testing.T) {
 dir:=t.TempDir();st,err:=store.Open(filepath.Join(dir,"vault.sqlite"));if err!=nil{t.Fatal(err)};defer st.Close()
 for _,i:=range []store.VaultItem{
 {PeerKey:"channel:5",MsgID:12,SeriesKey:"unknown",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:0,Size:0},
 {PeerKey:"channel:5",MsgID:13,SeriesKey:"unknown",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:0,Size:0},
 {PeerKey:"channel:5",MsgID:14,SeriesKey:"unknown",Title:"Same Title",Season:1,Episode:1,Quality:"576p",FileID:100,Size:1000},
 }{if err=st.PutVaultItem(i);err!=nil{t.Fatal(err)}}
 s:=&Server{st:st,dir:dir};w:=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodGet,"/api/vault/bulk?peer=channel:5&series=unknown&season=1&quality=576p",nil))
 var p struct{Episodes []bulkplan.Line;Bytes int64;Duplicates int;Choices int;ToQueue int `json:"to_queue"`};if w.Code!=200||json.Unmarshal(w.Body.Bytes(),&p)!=nil||len(p.Episodes)!=3||p.Duplicates!=0||p.Choices!=0||p.ToQueue!=1||p.Bytes!=1000{t.Fatalf("GET %d %s",w.Code,w.Body.String())}
 for _,line:=range p.Episodes{if line.MsgID!=14&&!line.Unavailable{t.Fatalf("unknown row offered as usable %+v",line)}}
 w=httptest.NewRecorder();s.handleVaultBulk(w,httptest.NewRequest(http.MethodPost,"/api/vault/bulk",strings.NewReader(`{"peer":"channel:5","series":"unknown","season":1,"quality":"576p"}`)));rows,e:=st.Downloads();if w.Code!=200||e!=nil||len(rows)!=1||rows[0].MsgID!=14{t.Fatalf("POST %s %+v %v",w.Body.String(),rows,e)}
 index,e:=st.VaultItems("channel:5");if e!=nil||len(index)!=3{t.Fatalf("index changed %+v %v",index,e)}
 t.Logf("unknown identities remain two unavailable entries, single known queued: %s",w.Body.String())
}
