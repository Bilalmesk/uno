package tg

import (
 "testing"
 wire "github.com/gotd/td/tg"
 "uno/internal/store"
)

func TestForumMarkerWireStoreIndependent(t *testing.T) {
 m:=dialogPageManager(t)
 const peer="channel:30"
 yes,no,unknown:=store.ForumTopicYes,store.ForumTopicNo,store.ForumTopicUnknown
 type observation struct { label string; id,revision int; header bool; mark store.ForumTopicMark; raw int; wantMark store.ForumTopicMark; wantRoot,wantTopic int }
 rows:=[]observation{
 {"initial no header",41,100,false,unknown,0,unknown,0,0},
 {"explicit nonforum thread",41,110,true,no,71,no,71,0},
 {"yes missing root cannot borrow nonforum root",41,120,true,yes,0,yes,0,0},
 {"yes complete",41,130,true,yes,72,yes,72,72},
 {"stale contradictory no",41,125,true,no,73,yes,72,72},
 {"equal known different root last observation",41,130,true,yes,74,yes,74,74},
 {"equal known no replaces pair",41,130,true,no,75,no,75,0},
 {"newer yes complete",41,140,true,yes,76,yes,76,76},
 {"newer yes missing root",41,150,true,yes,0,yes,0,0},
 {"newer absent header retains pair",41,160,false,unknown,0,yes,0,0},
 {"older known after newer unknown rejected by row revision",41,155,true,yes,77,yes,0,0},
 {"fresh distinct message",42,160,true,yes,99,yes,99,99},
 }
 for _,r:=range rows {
  t.Run(r.label,func(t *testing.T){
   msg:=&wire.Message{ID:r.id, PeerID:&wire.PeerChannel{ChannelID:30},FromID:&wire.PeerUser{UserID:2},Date:100,EditDate:r.revision,Message:"DUMMY"}
   if r.header {h:=&wire.MessageReplyHeader{ForumTopic:r.mark==yes};if r.raw>0 {h.SetReplyToTopID(r.raw)};msg.ReplyTo=h}
   got:=m.messageForCache(peer,msg)
   if got.ForumTopic!=r.mark||got.ForumTopicRoot!=r.raw {t.Fatalf("projection %+v expected marker=%d root=%d",got,r.mark,r.raw)}
   if err:=m.st.UpsertMessage(got);err!=nil {t.Fatal(err)}
   single,err:=m.st.GetMessage(peer,r.id);if err!=nil {t.Fatal(err)}
   history,err:=m.st.Messages(peer,0,100);if err!=nil {t.Fatal(err)}
   check:=func(x store.Message){id,ok:=x.TopicID();if x.ForumTopic!=r.wantMark||x.ForumTopicRoot!=r.wantRoot||id!=r.wantTopic||ok!=(r.wantTopic>0){t.Fatalf("stored marker=%d root=%d raw=%d id=%d ok=%t wanted %d/%d/%d",x.ForumTopic,x.ForumTopicRoot,x.ReplyToTop,id,ok,r.wantMark,r.wantRoot,r.wantTopic)}}
   check(single);found:=false;for _,x:=range history {if x.MsgID==r.id {check(x);found=true}}
   if !found {t.Fatal("history omitted row")}
   t.Logf("observed marker=%d root=%d legacy-raw=%d rev=%d topic=%d",single.ForumTopic,single.ForumTopicRoot,single.ReplyToTop,single.EditTS,r.wantTopic)
  })
 }
}
