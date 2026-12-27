package store
import "testing"

func TestForumMarkerActualPreColumnMigrationIndependent(t *testing.T) {
 path:=t.TempDir()+"/old.db"
 s,err:=Open(path);if err!=nil{t.Fatal(err)}
 if err=s.UpsertMessage(Message{PeerKey:"channel:30",MsgID:41,TS:100,Text:"DUMMY",ReplyToTop:71});err!=nil{t.Fatal(err)}
 for _,q:=range []string{"ALTER TABLE messages DROP COLUMN forum_topic_root","ALTER TABLE messages DROP COLUMN forum_topic"}{if _,err=s.db.Exec(q);err!=nil{t.Fatal(err)}}
 if err=s.Close();err!=nil{t.Fatal(err)}
 s,err=Open(path);if err!=nil{t.Fatal(err)};defer s.Close()
 a,err:=s.GetMessage("channel:30",41);if err!=nil{t.Fatal(err)}
 b,err:=s.Messages("channel:30",0,50);if err!=nil||len(b)!=1{t.Fatalf("history %v %v",b,err)}
 for _,m:=range []Message{a,b[0]}{if id,ok:=m.TopicID();m.ForumTopic!=ForumTopicUnknown||m.ForumTopicRoot!=0||m.ReplyToTop!=71||id!=0||ok{t.Fatalf("bad migration %+v",m)}}
 t.Log("actual absent-column migration preserves raw thread root; pair unknown")
}
