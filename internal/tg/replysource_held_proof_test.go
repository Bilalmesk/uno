package tg

import (
 "context"
 "errors"
 "testing"

 wire "github.com/gotd/td/tg"
 "uno/internal/store"
)
type replyProofHeld struct { onRead func(); reply wire.MessagesMessagesClass }
func(f *replyProofHeld) ChannelsGetMessages(_ context.Context,_ *wire.ChannelsGetMessagesRequest)(wire.MessagesMessagesClass,error){f.onRead();return f.reply,nil}
func(f *replyProofHeld) MessagesGetMessages(_ context.Context,_ []wire.InputMessageClass)(wire.MessagesMessagesClass,error){f.onRead();return f.reply,nil}
func TestProofReplySourceHeldRefill(t *testing.T){
 const key="channel:30"
 const id=40
 const old="DUMMY-OLD"
 for _,name:=range []string{"hide","edit","timer-delete"}{t.Run(name,func(t *testing.T){
  m:=replyManager(t)
  orig:=store.Message{PeerKey:key,MsgID:id,SenderKey:"user:2",TS:1000,Text:old,AutoDelete:name=="timer-delete"}
  api:=&replyProofHeld{reply:&wire.MessagesChannelMessages{Messages:[]wire.MessageClass{&wire.Message{ID:id,PeerID:&wire.PeerChannel{ChannelID:30},FromID:&wire.PeerUser{UserID:2},Date:1000,Message:old}}}}
  epoch:=m.st.CollectRefillEpoch()
  api.onRead=func(){
    if err:=m.st.UpsertMessage(orig);err!=nil{t.Fatal(err)}
    switch name{
    case "hide":if ok,err:=m.st.HideMessage(key,id,true);err!=nil||!ok{t.Fatalf("hide %v %v",ok,err)}
    case "edit": orig.Text="DUMMY-CURRENT";orig.EditTS=2000;if err:=m.st.UpsertMessage(orig);err!=nil{t.Fatal(err)}
    case "timer-delete":if err:=m.st.DeleteMessage(key,id);err!=nil{t.Fatal(err)};if m.st.CollectRefillEpoch()==epoch{t.Fatal("timer delete did not advance refill epoch")}
    }
  }
  p,err:=m.replySource(t.Context(),api,live(),key,id)
  t.Logf("case %s preview=%+v err=%v epoch=%d now=%d",name,p,err,epoch,m.st.CollectRefillEpoch())
  switch name{
  case "hide":if !errors.Is(err,ErrReplySourceGone){t.Fatalf("hidden should deny, got %v %v",p,err)}
  case "edit":if err!=nil||p.Text!="DUMMY-CURRENT"{t.Fatalf("newer edit must win: %v %v",p,err)}
  case "timer-delete":if err!=nil||p.Text!=old{t.Fatalf("expected observed stale raw refill, got %v %v",p,err)}
    if _,err:=m.st.GetMessage(key,id);err!=nil{t.Fatalf("expected observed resurrection in store: %v",err)}
  }
 })}
}
