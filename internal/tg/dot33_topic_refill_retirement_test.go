package tg

import (
 "context"
 "database/sql"
 "errors"
 "testing"
 "time"

 "github.com/gotd/td/tg"
 "uno/internal/store"
)

// Synthetic RPC only: the held reply carries a fully flagged same-topic row.
func TestDot33TopicRefillRetirement(t *testing.T) {
 for _, mode := range []string{"timed", "unrelated", "kept-edit"} {
  t.Run(mode, func(t *testing.T) {
   m, st := keepManager(t)
   const key = "channel:9"
   const other = "channel:10"
   const topic, id = 42, 50
   if err := st.UpsertPeer(store.Peer{Key:key, Kind:store.KindChannel, ID:9, AccessHash:44, Forum:true}); err != nil { t.Fatal(err) }
   seed := store.Message{PeerKey:key, MsgID:id, Text:"synthetic cached newer", EditTS:222, AutoDelete:mode=="timed"}
   if err := st.UpsertMessage(seed); err != nil { t.Fatal(err) }
   if err := st.UpsertMessage(store.Message{PeerKey:other, MsgID:id, Text:"synthetic sibling", AutoDelete:true}); err != nil { t.Fatal(err) }
   ctx,cancel := context.WithTimeout(t.Context(),5*time.Second)
   defer cancel()
   arrived,release := make(chan struct{}),make(chan struct{})
   hdr := &tg.MessageReplyHeader{}
   hdr.SetForumTopic(true)
   hdr.SetReplyToMsgID(topic+1)
   hdr.SetReplyToTopID(topic)
   msg := &tg.Message{ID:id, PeerID:&tg.PeerChannel{ChannelID:9}, Message:"synthetic stale raw", EditDate:111}
   if mode == "unrelated" { msg.Message = seed.Text; msg.EditDate = int(seed.EditTS) }
   msg.SetReplyTo(hdr)
   live := &tg.Message{ID:id+1, PeerID:&tg.PeerChannel{ChannelID:9}, Message:"synthetic live control"}
   live.SetReplyTo(hdr)
   fixture := topicWireFunc(func(c context.Context, req *tg.MessagesGetRepliesRequest)(tg.MessagesMessagesClass,error){
    close(arrived)
    select {case <-release: case <-c.Done():return nil,c.Err()}
    return &tg.MessagesChannelMessages{Messages:[]tg.MessageClass{live,msg}, Count:2}, nil
   })
   type result struct { page MessagePage; err error }
   done := make(chan result,1)
   go func(){p,e:=m.readTopicPage(ctx,fixture,key,topic,100,20,func()bool{return true});done<-result{p,e}}()
   select {case <-arrived:case <-ctx.Done():t.Fatal("RPC did not reach hold")}
   switch mode {
   case "timed":
    if err:=st.DeleteMessage(key,id);err!=nil{t.Fatal(err)}
    if _,err:=st.GetMessage(key,id);!errors.Is(err,sql.ErrNoRows){t.Fatalf("deletion failed before reply: %v",err)}
   case "unrelated":
    if err:=st.DeleteMessage(other,id);err!=nil{t.Fatal(err)}
   case "kept-edit":
    if kept,err:=st.MarkDeleted(key,id,333);err!=nil||!kept{t.Fatalf("keep failed: %v %v",kept,err)}
   }
   close(release)
   var got result
   select{case got=<-done:case <-ctx.Done():t.Fatal("RPC did not return")}
   if got.err!=nil{t.Fatal(got.err)}
   if len(got.page.Messages)<1||got.page.Messages[0].MsgID!=id+1{t.Fatalf("live control lost: %+v",got.page.Messages)}
   saved,err:=st.GetMessage(key,id)
   if mode=="timed" {
    hits,indexErr:=st.SearchPeer("synthetic stale raw",key,5)
    if !errors.Is(err,sql.ErrNoRows)||indexErr!=nil||len(hits)!=0 {t.Fatalf("cache protection failed: row=%v FTS=%d indexErr=%v",err,len(hits),indexErr)}
    if got.page.NextBefore!=id {t.Errorf("scoped removed wire row should advance cursor: got %d want %d",got.page.NextBefore,id)}
    if len(got.page.Messages)!=1{t.Errorf("cache correctly refused timed row but returned page leaked %d rows: %+v",len(got.page.Messages),got.page.Messages)}
    if sibling,err:=st.GetMessage(other,id);err!=nil||sibling.Text!="synthetic sibling"{t.Fatal("unrelated peer changed")}
   } else {
    if err!=nil||saved.Text!="synthetic cached newer"{t.Fatalf("canonical cache lost: %+v %v",saved,err)}
    if len(got.page.Messages)!=2{t.Fatalf("surviving topic row missing: %d",len(got.page.Messages))}
    returned:=got.page.Messages[1]
    if mode=="unrelated" {
     if _,err:=st.GetMessage(other,id);!errors.Is(err,sql.ErrNoRows){t.Fatal("unrelated deletion not applied")}
    } else if !saved.Deleted {t.Fatal("canonical kept flag lost")}
    if returned.Text!=saved.Text||returned.EditTS!=saved.EditTS||returned.Deleted!=saved.Deleted {
     t.Errorf("returned noncanonical row: text=%q edit=%d deleted=%v; store=%q edit=%d deleted=%v",returned.Text,returned.EditTS,returned.Deleted,saved.Text,saved.EditTS,saved.Deleted)
    }
   }
  })
 }
}
