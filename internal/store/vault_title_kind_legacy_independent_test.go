package store
import "testing"
func TestVaultTitleKindLegacyMigrationIndependent(t *testing.T){
 path:=t.TempDir()+"/legacy.db";s,e:=Open(path);if e!=nil{t.Fatal(e)}
 if e=s.SetMatch(VaultMatch{SeriesKey:"fixture",TMDbID:100,Title:"DUMMY",Confirmed:true});e!=nil{t.Fatal(e)}
 for _,q:=range []string{"ALTER TABLE vault_matches DROP COLUMN media_kind","ALTER TABLE vault_matches DROP COLUMN local_title"}{if _,e=s.db.Exec(q);e!=nil{t.Fatal(e)}}
 if e=s.Close();e!=nil{t.Fatal(e)};s,e=Open(path);if e!=nil{t.Fatal(e)};defer s.Close()
 m,ok,e:=s.MatchOf("fixture");if e!=nil||!ok||m.TMDbID!=100||m.Title!="DUMMY"||!m.Confirmed||m.MediaKind!=""||m.LocalTitle!=""{t.Fatalf("legacy changed %+v %t %v",m,ok,e)}
 t.Logf("actual legacy absent-column migration: %+v",m)
}
func TestVaultConfirmedKindUnaffectedByGuessIndependent(t *testing.T){
 s:=openTest(t)
 if e:=s.SetMatch(VaultMatch{SeriesKey:"fixture",TMDbID:100,MediaKind:"movie",Title:"DUMMY Film",LocalTitle:"اسم فيلم",Confirmed:true});e!=nil{t.Fatal(e)}
 if e:=s.SetMatch(VaultMatch{SeriesKey:"fixture",TMDbID:999,MediaKind:"tv",Title:"DUMMY Guess",LocalTitle:"اسم آخر",Confirmed:false});e!=nil{t.Fatal(e)}
 m,ok,e:=s.MatchOf("fixture");if e!=nil||!ok{t.Fatal(e)}
 t.Logf("confirmed film then unconfirmed distinct tv: %+v",m)
 if m.TMDbID!=100||m.MediaKind!="movie"||m.LocalTitle!="اسم فيلم"{t.Fatal("unconfirmed guess changed confirmed media kind")}
}
