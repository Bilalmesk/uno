package store
import "testing"
func TestVaultLocalizedTitleRematchIndependent(t *testing.T){
 s,e:=Open(":memory:");if e!=nil{t.Fatal(e)};defer s.Close()
 if e=s.SetMatch(VaultMatch{SeriesKey:"fixture",TMDbID:100,Title:"DUMMY A",LocalTitle:"اسم أ",Confirmed:true});e!=nil{t.Fatal(e)}
 if e=s.SetMatch(VaultMatch{SeriesKey:"fixture",TMDbID:101,Title:"DUMMY B",LocalTitle:"",Confirmed:true});e!=nil{t.Fatal(e)}
 m,ok,e:=s.MatchOf("fixture");if e!=nil||!ok{t.Fatal(e)};t.Logf("rematched id=%d title=%q local=%q",m.TMDbID,m.Title,m.LocalTitle)
 if m.TMDbID!=101||m.Title!="DUMMY B"||m.LocalTitle!=""{t.Fatal("Arabic title crossed confirmed identity rematch")}
}
