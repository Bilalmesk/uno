package server
import (
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
 "uno/internal/store"
)
func TestVaultTitleRematchIndependent(t *testing.T){
 st,e:=store.Open(":memory:");if e!=nil{t.Fatal(e)};defer st.Close()
 s:=&Server{st:st,dir:t.TempDir()}
 write:=func(id int64,english,local string){if e:=st.SetMatch(store.VaultMatch{SeriesKey:"fixture",TMDbID:id,Title:english,LocalTitle:local,Confirmed:true});e!=nil{t.Fatal(e)}}
 read:=func()(store.VaultMatch){m,ok,e:=st.MatchOf("fixture");if e!=nil||!ok{t.Fatal(e)};return m}
 request:=func(body string){w:=httptest.NewRecorder();s.handleVaultMatch(w,httptest.NewRequest(http.MethodPost,"/api/vault/match",strings.NewReader(body)));if w.Code!=200{t.Fatalf("HTTP %d %s",w.Code,w.Body.String())}}
 write(100,"DUMMY A","اسم أ")
 write(100,"DUMMY A","");if m:=read();m.LocalTitle!="اسم أ"{t.Fatal("same identified title lost translation")}
 write(101,"DUMMY B","");if m:=read();m.TMDbID!=101||m.LocalTitle!=""{t.Fatal("different ID retained translation")}
 write(101,"DUMMY B","اسم ب");if m:=read();m.LocalTitle!="اسم ب"{t.Fatal("fresh translation not stored")}
 // There is no provider kind column. Simulate confirmed earlier translated
 // match, then real local endpoint confirmation of different media kind with
 // same numeric ID and no translation credential. No external request.
 write(100,"DUMMY Film","اسم فيلم")
 request(`{"series_key":"fixture","tmdb_id":100,"title":"DUMMY Series","kind":"tv","year":2020}`)
 m:=read();t.Logf("same numeric ID kind-changing rematch: id=%d title=%q local=%q",m.TMDbID,m.Title,m.LocalTitle)
 if m.LocalTitle!=""{t.Fatal("same numeric ID different media kind retained old translation")}
}
