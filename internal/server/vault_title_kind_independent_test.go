package server
import(
 "net/http"
 "net/http/httptest"
 "strings"
 "testing"
 "uno/internal/store"
)
func TestVaultTitleKindRematchIndependent(t *testing.T){
 st,e:=store.Open(":memory:");if e!=nil{t.Fatal(e)};defer st.Close()
 s:=&Server{st:st,dir:t.TempDir()}
 write:=func(id int64,kind,english,local string){if e:=st.SetMatch(store.VaultMatch{SeriesKey:"fixture",TMDbID:id,MediaKind:kind,Title:english,LocalTitle:local,Confirmed:true});e!=nil{t.Fatal(e)}}
 read:=func()(store.VaultMatch){m,ok,e:=st.MatchOf("fixture");if e!=nil||!ok{t.Fatal(e)};return m}
 request:=func(body string){w:=httptest.NewRecorder();s.handleVaultMatch(w,httptest.NewRequest(http.MethodPost,"/api/vault/match",strings.NewReader(body)));if w.Code!=200{t.Fatalf("HTTP %d %s",w.Code,w.Body.String())}}
 write(100,"tv","DUMMY A","اسم أ")
 request(`{"series_key":"fixture","tmdb_id":100,"title":"DUMMY A","kind":"tv"}`)
 if m:=read();m.MediaKind!="tv"||m.LocalTitle!="اسم أ"{t.Fatal("same verified identity lost translation",m)}
 request(`{"series_key":"fixture","tmdb_id":101,"title":"DUMMY B","kind":"tv"}`)
 if m:=read();m.TMDbID!=101||m.LocalTitle!=""{t.Fatal("different ID retained translation",m)}
 write(101,"tv","DUMMY B","اسم ب");if m:=read();m.LocalTitle!="اسم ب"{t.Fatal("fresh translation not stored",m)}
 write(100,"movie","DUMMY Film","اسم فيلم")
 request(`{"series_key":"fixture","tmdb_id":100,"title":"DUMMY Series","kind":"tv","year":2020}`)
 m:=read();t.Logf("same numeric ID distinct kind: id=%d kind=%q title=%q local=%q",m.TMDbID,m.MediaKind,m.Title,m.LocalTitle)
 if m.MediaKind!="tv"||m.LocalTitle!=""{t.Fatal("same numeric ID different media kind retained old translation")}
 write(100,"tv","DUMMY Series","اسم مسلسل");m=read();if m.LocalTitle!="اسم مسلسل"{t.Fatal("explicit translated replacement failed")}
}
