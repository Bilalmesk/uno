package tg

import(
 "context"
 "database/sql"
 "errors"
 "testing"
 "time"

 "github.com/gotd/td/tg"
 "uno/internal/store"
)

func TestDot33TopicWindowRetirement(t *testing.T) {
 for _, mode:=range []string{"around-anchor","unread-anchor","sparse-prior","sparse-next","kept-edit","unrelated","cancel-at-apply"} {
  t.Run(mode,func(t *testing.T){
   m,st:=keepManager(t)
   const key="channel:9"
   const other="channel:10"
   const topic=42
   const requested=50
   unread:= mode=="unread-anchor"||mode=="sparse-prior"||mode=="sparse-next"
   sparse:= mode=="sparse-prior"||mode=="sparse-next"
   removed:=requested
   if mode=="sparse-prior"{removed=49}
   if mode=="sparse-next"{removed=51}
   if err:=st.UpsertPeer(store.Peer{Key:key,Kind:store.KindChannel,ID:9,AccessHash:44,Forum:true});err!=nil{t.Fatal(err)}
   for _,row:=range []store.Message{
    {PeerKey:key,MsgID:removed,Text:"synthetic newer",EditTS:222,AutoDelete:mode=="around-anchor"||mode=="unread-anchor"||sparse},
    {PeerKey:other,MsgID:removed,Text:"synthetic other",AutoDelete:true},
   }{if err:=st.UpsertMessage(row);err!=nil{t.Fatal(err)}}
   ctx,cancel:=context.WithTimeout(t.Context(),5*time.Second)
   defer cancel()
   hdr:=&tg.MessageReplyHeader{}
   hdr.SetForumTopic(true)
   hdr.SetReplyToMsgID(topic+1)
   hdr.SetReplyToTopID(topic)
   mk:=func(id int)*tg.Message{
    msg:=&tg.Message{ID:id,PeerID:&tg.PeerChannel{ChannelID:9},Message:"synthetic raw"}
    if id==removed{msg.EditDate=111}
    if mode=="unrelated"&&id==removed{msg.Message="synthetic newer";msg.EditDate=222}
    msg.SetReplyTo(hdr)
    return msg
   }
   messages:=[]tg.MessageClass{mk(51),mk(50),mk(49)}
   if sparse { messages=[]tg.MessageClass{mk(51),mk(49)} }
   // Anchor removal must not be conflated with a genuine wire gap. In the
   // anchor case the two surviving neighbor rows are intentionally absent.
   if mode=="around-anchor"||mode=="unread-anchor"{messages=[]tg.MessageClass{mk(50)}}
   arrived,release:=make(chan struct{}),make(chan struct{})
   afterRPC:=false
   postChecks:=0
   current:=func()bool{
    if afterRPC{
     postChecks++
     if mode=="cancel-at-apply"&&postChecks==2{cancel()}
    }
    return true
   }
   fixture:=topicWireFunc(func(c context.Context,req *tg.MessagesGetRepliesRequest)(tg.MessagesMessagesClass,error){
    if req.MsgID!=topic||req.OffsetID!=requested{t.Errorf("bad scope: %+v",req)}
    close(arrived)
    select{case <-release:case <-c.Done():return nil,c.Err()}
    afterRPC=true
    return &tg.MessagesChannelMessages{Messages:messages,Count:len(messages)},nil
   })
   type result struct{rows []store.Message; anchor int; err error}
   done:=make(chan result,1)
   go func(){r,a,e:=m.topicWindow(ctx,fixture,key,topic,requested,unread,current);done<-result{r,a,e}}()
   select{case <-arrived:case <-ctx.Done():t.Fatal("no held RPC")}
   switch mode{
   case "around-anchor","unread-anchor","sparse-prior","sparse-next":
    if err:=st.DeleteMessage(key,removed);err!=nil{t.Fatal(err)}
    if _,err:=st.GetMessage(key,removed);!errors.Is(err,sql.ErrNoRows){t.Fatalf("setup removal failed: %v",err)}
   case "kept-edit":
    if keep,err:=st.MarkDeleted(key,removed,333);err!=nil||!keep{t.Fatalf("setup keep: %v %v",keep,err)}
   case "unrelated":
    if err:=st.DeleteMessage(other,removed);err!=nil{t.Fatal(err)}
   }
   close(release)
   var got result
   // cancel-at-apply deliberately cancels the context, but wait for the
   // deterministic completion rather than racing it against ctx.Done.
   select{case got=<-done:case <-time.After(6*time.Second):t.Fatal("window did not return")}
   if mode=="cancel-at-apply"{
    if postChecks<2||ctx.Err()==nil{t.Fatal("cancel injection did not reach apply")}
    if got.err==nil||len(got.rows)!=0||got.anchor!=0{t.Errorf("cancel at apply admitted window: anchor=%d rows=%d err=%v",got.anchor,len(got.rows),got.err)}
    return
   }
   if got.err!=nil{t.Fatal(got.err)}
   if mode=="around-anchor"||mode=="unread-anchor"||sparse {
    if _,err:=st.GetMessage(key,removed);!errors.Is(err,sql.ErrNoRows){t.Fatalf("cache restored timed row: %v",err)}
    if sibling,e:=st.GetMessage(other,removed);e!=nil||sibling.Text!="synthetic other"{t.Fatal("unrelated row changed")}
    if got.anchor!=0||len(got.rows)!=0{t.Errorf("removed ID %d incorrectly authorized window: anchor=%d rows=%d",removed,got.anchor,len(got.rows))}
    return
   }
   saved,err:=st.GetMessage(key,requested)
   if err!=nil||saved.Text!="synthetic newer"{t.Fatalf("canonical row lost: %+v %v",saved,err)}
   if got.anchor!=requested||len(got.rows)!=3{t.Fatalf("control window wrong: anchor=%d rows=%d",got.anchor,len(got.rows))}
   for _,r:=range got.rows{
    if r.MsgID==requested&&(r.Text!=saved.Text||r.EditTS!=saved.EditTS||r.Deleted!=saved.Deleted){
     t.Errorf("noncanonical anchor: text=%q edit=%d deleted=%v; store=%q edit=%d deleted=%v",r.Text,r.EditTS,r.Deleted,saved.Text,saved.EditTS,saved.Deleted)
    }
   }
  })
 }
}
