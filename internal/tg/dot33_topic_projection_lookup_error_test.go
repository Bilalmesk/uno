package tg

import (
 "context"
 "testing"

 "github.com/gotd/td/tg"
 "uno/internal/store"
)

// A failed canonical read is not the same as a removed row. Close only the
// disposable test store after admission, leaving the scope predicate current;
// this deterministically exercises a non-NoRows SQL error during projection.
func TestDot33TopicProjectionLookupError(t *testing.T) {
 for _, mode := range []string{"page","window"} {
  t.Run(mode,func(t *testing.T){
   m,st:=keepManager(t)
   const key="channel:9"
   const topic=42
   if err:=st.UpsertPeer(store.Peer{Key:key,Kind:store.KindChannel,ID:9,AccessHash:44,Forum:true});err!=nil{t.Fatal(err)}
   hdr:=&tg.MessageReplyHeader{}
   hdr.SetForumTopic(true)
   hdr.SetReplyToMsgID(topic+1)
   hdr.SetReplyToTopID(topic)
   msg:=&tg.Message{ID:50,PeerID:&tg.PeerChannel{ChannelID:9},Message:"synthetic admitted row"}
   msg.SetReplyTo(hdr)
   afterRPC:=false
   postChecks:=0
   current:=func()bool{
    if afterRPC {
     postChecks++
     if postChecks==3{
      if _,err:=st.GetMessage(key,50);err!=nil{t.Fatalf("row was not admitted: %v",err)}
      if err:=st.Close();err!=nil{t.Fatalf("test close: %v",err)}
     }
    }
    return true
   }
   fixture:=topicWireFunc(func(context.Context,*tg.MessagesGetRepliesRequest)(tg.MessagesMessagesClass,error){
    afterRPC=true
    return &tg.MessagesChannelMessages{Messages:[]tg.MessageClass{msg},Count:1},nil
   })
   if mode=="page" {
    page,err:=m.readTopicPage(t.Context(),fixture,key,topic,100,20,current)
    if postChecks<3{t.Fatal("lookup failure injection missed")}
    if err==nil{t.Errorf("non-NoRows lookup failure silently reported page success: rows=%d cursor=%d",len(page.Messages),page.NextBefore)}
   }else{
    rows,anchor,err:=m.topicWindow(t.Context(),fixture,key,topic,50,false,current)
    if postChecks<3{t.Fatal("lookup failure injection missed")}
    if err==nil{t.Errorf("non-NoRows lookup failure silently reported window success: rows=%d anchor=%d",len(rows),anchor)}
   }
  })
 }
}
