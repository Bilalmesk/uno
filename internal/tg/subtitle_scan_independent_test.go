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
 sub,e:=st.VaultSubtitles("chat:9");if e!=nil||len(sub)!=1||sub[0].Episode!=6||sub[0].Language!="ar"||sub[0].SeriesKey!="dummy"{t.Fatalf("first scan %+v %v",sub,e)}
 peer,e:=st.VaultSubtitles("chat:99");if e!=nil||len(peer)!=0{t.Fatal("unrelated peer returned subtitle")}
 scan(makeDoc(11,"DUMMY.S01E06.en.srt"));sub,e=st.VaultSubtitles("chat:9");if e!=nil||len(sub)!=1||sub[0].Language!="en"||sub[0].SeriesKey!="dummy"{t.Fatalf("replacement %+v %v",sub,e)}
 scan(makeDoc(11,"DUMMY.S01E06.720p.mkv"));sub,e=st.VaultSubtitles("chat:9");items,ie:=st.VaultItems("chat:9");if e!=nil||ie!=nil{t.Fatal(e,ie)}
 t.Logf("reobserved same msg as video: subtitles=%+v video=%+v",sub,items)
 if len(sub)!=0||len(items)!=1{t.Fatal("subtitle→video did not remove stale subtitle")}
 scan(makeDoc(12,"DUMMY.S01E06.ar.srt"));gone:=makeDoc(12,"DUMMY.S01E06.ar.srt");gone.Media=nil;scan(gone);sub,e=st.VaultSubtitles("chat:9");if e!=nil{t.Fatal(e)};t.Logf("reobserved same message with no media: subtitles=%+v",sub);if len(sub)!=0{t.Error("observed no-media message kept stale subtitle metadata")}
}
func TestSubtitleLanguageIndependent(t *testing.T){
 for _,c:=range []struct{name,want,stem string}{{"DUMMY S01E06 arabic.ass","ar","DUMMY S01E06"},{"DUMMY.S01E06.ar.en.srt","","DUMMY.S01E06.ar.en"},{"DUMMY.Ar.Name.S01E06.srt","","DUMMY.Ar.Name.S01E06"},{"DUMMY.S01E06.fr.srt","fr","DUMMY.S01E06"},{"DUMMY.Ar.Name.S01E06.ar.srt","ar","DUMMY.Ar.Name.S01E06"}}{lang,ok:=subtitleFile(c.name);stem:=subtitleEpisodeName(c.name);t.Logf("filename %q: %q subtitle=%t stem=%q",c.name,lang,ok,stem);if lang!=c.want||!ok||stem!=c.stem{t.Errorf("language or stem incorrect for %q",c.name)}}
}
