package tg

import(
 "context"
 "database/sql"
 "errors"
 "testing"

 "github.com/gotd/td/tg"
 "uno/internal/store"
)

func TestDot33TopicProjectionAfterApply(t *testing.T){
 for _,mode:=range []string{"duplicate-page","duplicate-window","sparse-prior-late-timer","cancel-page-after-apply","cancel-window-after-apply"}{
 t.Run(mode,func(t *testing.T){
  m,st:=keepManager(t)
  const key="channel:9"
  const topic=42
  if err:=st.UpsertPeer(store.Peer{Key:key,Kind:store.KindChannel,ID:9,AccessHash:44,Forum:true});err!=nil{t.Fatal(err)}
  hdr:=&tg.MessageReplyHeader{}
  hdr.SetForumTopic(true)
  hdr.SetReplyToMsgID(topic+1)
  hdr.SetReplyToTopID(topic)
  makeMsg:=func(id int)*tg.Message{m:=&tg.Message{ID:id,PeerID:&tg.PeerChannel{ChannelID:9},Message:"synthetic row"};m.SetReplyTo(hdr);return m}
  data:=[]tg.MessageClass{makeMsg(50)}
  if mode=="duplicate-page"||mode=="duplicate-window"{data=append(data,makeMsg(50))}
  if mode=="sparse-prior-late-timer"{
   // The first copy is admitted and the second positively discovers a timer
   // on an already kept-deleted row. The canonical row must disappear before
   // projection and must not serve as the only prior-side gap evidence.
   if err:=st.UpsertMessage(store.Message{PeerKey:key,MsgID:49,Text:"synthetic kept"});err!=nil{t.Fatal(err)}
   if kept,err:=st.MarkDeleted(key,49,333);err!=nil||!kept{t.Fatalf("keep setup %v %v",kept,err)}
   timed:=makeMsg(49)
   timed.TTLPeriod=5
   data=[]tg.MessageClass{makeMsg(51),makeMsg(49),timed}
  }
  ctx,cancel:=context.WithCancel(t.Context());defer cancel()
  afterRPC:=false
  postChecks:=0
  current:=func()bool{
   if afterRPC{
    postChecks++
    // The post-apply check evaluates ctx.Err before invoking current. Model
    // cancellation at that exact boundary, before canonical reads.
    if (mode=="cancel-page-after-apply"||mode=="cancel-window-after-apply")&&postChecks==3{cancel()}
   }
   return true
  }
  fixture:=topicWireFunc(func(context.Context,*tg.MessagesGetRepliesRequest)(tg.MessagesMessagesClass,error){
   afterRPC=true
   return &tg.MessagesChannelMessages{Messages:data,Count:len(data)},nil
  })
  if mode=="duplicate-page"||mode=="cancel-page-after-apply"{
   page,err:=m.readTopicPage(ctx,fixture,key,topic,100,20,current)
   if mode=="cancel-page-after-apply"{
    if postChecks<3||ctx.Err()==nil{t.Fatal("cancellation hook missed")}
    if err==nil||len(page.Messages)!=0{t.Errorf("cancelled projection returned %d rows, err=%v",len(page.Messages),err)}
   } else {
    if err!=nil||len(page.Messages)!=1||page.NextBefore!=50{t.Errorf("duplicate returned page: %d rows cursor=%d err=%v",len(page.Messages),page.NextBefore,err)}
   }
   return
  }
  rows,anchor,err:=m.topicWindow(ctx,fixture,key,topic,50,mode=="sparse-prior-late-timer",current)
  if mode=="cancel-window-after-apply"{
   if postChecks<3||ctx.Err()==nil{t.Fatal("cancellation hook missed")}
   if err==nil||len(rows)!=0||anchor!=0{t.Errorf("cancelled projection returned %d rows anchor=%d err=%v",len(rows),anchor,err)}
  }else if mode=="sparse-prior-late-timer"{
   if _,e:=st.GetMessage(key,49);!errors.Is(e,sql.ErrNoRows){t.Fatalf("timer did not remove canonical prior: %v",e)}
   if _,e:=st.GetMessage(key,51);e!=nil{t.Fatalf("valid next was lost: %v",e)}
   if err!=nil||anchor!=0||len(rows)!=0{t.Errorf("missing canonical prior authorized gap: rows=%d anchor=%d err=%v",len(rows),anchor,err)}
  }else if err!=nil||len(rows)!=1||anchor!=50{t.Errorf("duplicate returned window: rows=%d anchor=%d err=%v",len(rows),anchor,err)}
 })
 }
}
