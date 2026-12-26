package tg

import (
 "testing"
 wire "github.com/gotd/td/tg"
 "uno/internal/store"
)

// Exact candidate behavior probe. Every row is synthetic. Drive the real
// receive-delete policy inside the held read callback, then public cached
// preview and ordinary history-page quote lookup as a later reader would.
func TestProofReplySourceOrdinaryDeletion(t *testing.T) {
 for _, lane:=range []struct{name,key string; channel int64; peer wire.PeerClass}{
  {"channel","channel:30",30,&wire.PeerChannel{ChannelID:30}},
  {"common","user:2",0,&wire.PeerUser{UserID:2}},
 }{
  for _, policy:=range []struct{name string; keep,cached bool}{
   {"nonkeep-cached",false,true},
   {"nonkeep-absent",false,false},
   {"keep-cached",true,true},
   {"keep-absent",true,false},
  }{
   t.Run(lane.name+"/"+policy.name,func(t *testing.T){
    m:=replyManager(t)
    if policy.keep{if err:=m.SetKeep(t.Context(),KeepSettings{KeepDeleted:true});err!=nil{t.Fatal(err)}}
    if m.Keep().KeepDeleted!=policy.keep{t.Fatal("wrong keep policy")}
    const id=40
    const dummy="DUMMY-ORDINARY-SOURCE"
    epoch:=m.st.CollectRefillEpoch()
    // Source is absent when the captured read starts, then optionally arrives
    // before the remote delete. A common-sequence deletion cannot affect the
    // same numeric id in an independent channel.
    if lane.channel==0{
      if err:=m.st.UpsertMessage(store.Message{PeerKey:"channel:30",MsgID:id,TS:1000,Text:"DUMMY-OTHER-CHANNEL"});err!=nil{t.Fatal(err)}
    }
    api:=&replyOwnershipRPC{reply:&wire.MessagesChannelMessages{Messages:[]wire.MessageClass{&wire.Message{ID:id,PeerID:lane.peer,FromID:&wire.PeerUser{UserID:2},Date:1000,Message:dummy}}}}
    api.onRead=func(){
      if policy.cached{if err:=m.st.UpsertMessage(store.Message{PeerKey:lane.key,MsgID:id,SenderKey:"user:2",TS:1000,Text:dummy});err!=nil{t.Fatal(err)}}
      if err:=m.onAnyDeleteMessages(t.Context(),wire.Entities{},lane.channel,[]int{id});err!=nil{t.Fatal(err)}
      got,err:=m.st.GetMessage(lane.key,id)
      if policy.keep&&policy.cached{
        if err!=nil||!got.Deleted{t.Fatalf("intentional kept row not retained: %v %v",got,err)}
      }else if err==nil{t.Fatalf("expected absent/deleted row before held response: %+v",got)}
    }
    preview,err:=m.replySource(t.Context(),api,live(),lane.key,id)
    if err!=nil||preview.Text!=dummy{t.Fatalf("expected observed raw old preview, got %+v %v",preview,err)}
    row,err:=m.st.GetMessage(lane.key,id)
    if err!=nil{t.Fatal(err)}
    if row.Deleted!=(policy.keep&&policy.cached){t.Fatalf("unexpected persisted deletion flag: %+v",row)}
    // A revisit's canonical cache-first method requires no live RPC and now
    // answers the stale source. The ordinary history quote page does too.
    again,err:=m.ReplySource(t.Context(),lane.key,id)
    if err!=nil||again.Text!=dummy{t.Fatalf("cached revisit: %+v %v",again,err)}
    quotes,err:=m.st.FillReplyPreviews(t.Context(),lane.key,[]store.Message{{PeerKey:lane.key,MsgID:41,ReplyTo:id}})
    if err!=nil||quotes[id].Text!=dummy{t.Fatalf("page preview: %+v %v",quotes,err)}
    if lane.channel==0{other,err:=m.st.GetMessage("channel:30",id);if err!=nil||other.Text!="DUMMY-OTHER-CHANNEL"{t.Fatalf("independent channel changed: %+v %v",other,err)}}
    t.Logf("lane=%s policy=%s epoch=%d->%d persisted_deleted=%v immediate=%q cached_revisit=%q page=%q",lane.name,policy.name,epoch,m.st.CollectRefillEpoch(),row.Deleted,preview.Text,again.Text,quotes[id].Text)
   })
  }
 }
}
