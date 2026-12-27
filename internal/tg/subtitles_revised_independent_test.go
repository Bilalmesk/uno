package tg
import "testing"
func TestRevisedSubtitleLanguageIndependent(t *testing.T){
 for _,c:=range []struct{name,want string}{
 {"DUMMY S01E06 arabic.ass","ar"},{"DUMMY.S01E06.ar.en.srt","ar"},{"DUMMY.Ar.Name.S01E06.srt","ar"},{"DUMMY.S01E06.zz.srt",""},{"DUMMY.S01E06.fr.srt","fr"},
 }{got,ok:=subtitleFile(c.name);t.Logf("filename %q language=%q recognized=%t",c.name,got,ok);if got!=c.want||!ok{t.Fatalf("unexpected revised tokenization %q",got)}}
}
