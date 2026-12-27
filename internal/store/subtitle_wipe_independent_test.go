package store
import "testing"
func TestSubtitleWipeIndependent(t *testing.T){
 a:=openTest(t);b:=openTest(t)
 item:=VaultSubtitle{PeerKey:"channel:10",MsgID:7,SeriesKey:"dummy",Title:"DUMMY",Episode:1,Language:"ar",Name:"DUMMY.srt",Size:10,FileID:100}
 if e:=a.PutVaultSubtitle(item);e!=nil{t.Fatal(e)}
 other:=item;other.FileID=200;if e:=b.PutVaultSubtitle(other);e!=nil{t.Fatal(e)}
 if e:=a.WipeAccount();e!=nil{t.Fatal(e)}
 remaining,e:=a.VaultSubtitles("channel:10");independent,ie:=b.VaultSubtitles("channel:10")
 if e!=nil||ie!=nil||len(independent)!=1||independent[0].FileID!=200{t.Fatal("bad independent control",remaining,independent,e,ie)}
 t.Logf("local wipe completed; dummy subtitle rows remaining=%d; independent store rows=%d",len(remaining),len(independent))
 if len(remaining)!=0{t.Fatal("subtitle metadata survives local account wipe")}
 if e:=a.PutVaultSubtitle(item);e!=nil{t.Fatal(e)};other.PeerKey="channel:11";if e:=a.PutVaultSubtitle(other);e!=nil{t.Fatal(e)};if e:=a.DeleteVaultSubtitle("channel:10",7);e!=nil{t.Fatal(e)};one,e:=a.VaultSubtitles("channel:10");two,ie:=a.VaultSubtitles("channel:11");if e!=nil||ie!=nil||len(one)!=0||len(two)!=1{t.Fatal("scoped delete incorrect",one,two,e,ie)}
}
