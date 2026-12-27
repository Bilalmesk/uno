package tg

import(
 "context"
 "testing"
 wire "github.com/gotd/td/tg"
 "uno/internal/store"
)

func TestSubtitleScanReobservationIndependent(t *testing.T){
 st,e:=store.Open(t.TempDir()+"/fixture.db");if e!=nil{t.Fatal(e)};defer st.Close()
 m:=&Manager{st:st}
 makeDoc:=func(id int,name string)*wire.Message{v:=videoMessage(id,"");doc:=v.Media.(*wire.MessageMediaDocument).Document.(*wire.Document);doc.Attributes=[]wire.DocumentAttributeClass{&wire.DocumentAttributeFilename{FileName:name}};return v}
 scan:=func(msg *wire.Message){_,err:=m.scanPages(t.Context(),"chat:9",0,func(_ context.Context,offset,min int)([]wire.MessageClass,error){if offset==0{return []wire.MessageClass{msg},nil};return nil,nil},nil);if err!=nil{t.Fatal(err)}}
 scan(makeDoc(11,"DUMMY.S01E06.ar.srt"))
 sub,e:=st.VaultSubtitles("chat:9");if e!=nil||len(sub)!=1||sub[0].Episode!=6||sub[0].Language!="ar"{t.Fatalf("first scan %+v %v",sub,e)}
 peer,e:=st.VaultSubtitles("chat:99");if e!=nil||len(peer)!=0{t.Fatal("unrelated peer returned subtitle")}
 scan(makeDoc(11,"DUMMY.S01E06.en.srt"));sub,e=st.VaultSubtitles("chat:9");if e!=nil||len(sub)!=1||sub[0].Language!="en"{t.Fatalf("replacement %+v %v",sub,e)}
 scan(makeDoc(11,"DUMMY.S01E06.720p.mkv"));sub,e=st.VaultSubtitles("chat:9");items,ie:=st.VaultItems("chat:9");if e!=nil||ie!=nil{t.Fatal(e,ie)}
 t.Logf("reobserved same msg as video: subtitles=%+v video=%+v",sub,items)
 if len(sub)!=1||len(items)!=1{t.Fatal("expected current exact observed state with stale subtitle")}
}
func TestSubtitleLanguageIndependent(t *testing.T){
 for _,name:=range []string{"DUMMY S01E06 arabic.ass","DUMMY.S01E06.ar.en.srt","DUMMY.Ar.Name.S01E06.srt","DUMMY.S01E06.fr.srt"}{lang,ok:=subtitleFile(name);t.Logf("filename %q: %q subtitle=%t",name,lang,ok)}
}
