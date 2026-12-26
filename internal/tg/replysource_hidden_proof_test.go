package tg

import (
 "context"
 "testing"

 wire "github.com/gotd/td/tg"
 "uno/internal/store"
)

// This proof uses only a synthetic message and the repository's existing fake.
func TestProofReplySourceHiddenOriginal(t *testing.T) {
 m := replyManager(t)
 const key="channel:30"
 const id=40
 const dummy="DUMMY-HIDDEN-SOURCE"
 if err:=m.st.UpsertMessage(store.Message{PeerKey:key,MsgID:id,SenderKey:"user:2",TS:1000,Text:dummy});err!=nil{t.Fatal(err)}
 if found,err:=m.st.HideMessage(key,id,true);err!=nil||!found{t.Fatalf("hide: %v %v",found,err)}
 if _,ok,err:=m.st.ReplyPreviewOf(t.Context(),key,id);err!=nil||ok{t.Fatalf("hidden lookup should deny: %v %v",ok,err)}
 api:=&fakeReplySource{reply:&wire.MessagesChannelMessages{Messages:[]wire.MessageClass{&wire.Message{ID:id,PeerID:&wire.PeerChannel{ChannelID:30},FromID:&wire.PeerUser{UserID:2},Date:1000,Message:dummy}}}}
 preview,err:=m.replySource(context.Background(),api,live(),key,id)
 if err!=nil||preview.Text!=dummy{t.Fatalf("expected observed raw-return defect, got %v %v",preview,err)}
 if _,ok,err:=m.st.ReplyPreviewOf(t.Context(),key,id);err!=nil||ok{t.Fatalf("hidden DB flag should remain: %v %v",ok,err)}
 t.Logf("Observed raw hidden return despite cache denying it: %q, reads=%d",preview.Text,api.channels)
}
