package tg

import (
    "errors"
    "testing"

    wire "github.com/gotd/td/tg"
    "uno/internal/store"
)

func TestReplyReadDialogRemovalFixture(t *testing.T) {
    for _, channel := range []bool{false,true} {
        for _, action := range []DialogAction{DialogClear, DialogDelete} {
            for _, refused := range []bool{false,true} {
                label := "user"
                if channel {label = "channel"}
                if refused {label += "/refused"}
                t.Run(label+"/"+string(action),func(t *testing.T){
                    m, f := actionFixture(t,channel)
                    other, _ := actionFixture(t,channel)
                    id:=40
                    peer := f.state.Peer
                    reply := &wire.MessagesMessages{Messages: []wire.MessageClass{&wire.Message{ID:id,PeerID:peer,Date:1000,Message:"DUMMY-HELD-OLD"}}}
                    api:=&replyOwnershipRPC{reply:reply}
                    api.onRead=func(){
                        if err := m.st.UpsertMessage(store.Message{PeerKey:f.key,MsgID:id,TS:1000,Text:"DUMMY-LOCAL"}); err != nil {t.Fatal(err)}
                        if refused {
                            if channel && action == DialogDelete {f.failLeave=true} else {f.failClear=true}
                        }
                        otherAPI:=&replyOwnershipRPC{reply:reply}
                        otherAPI.onRead=func(){
                            err:=m.actOnDialog(t.Context(),f,f.key,action)
                            if (err!=nil)!=refused {t.Fatalf("action outcome %v refused=%t",err,refused)}
                            if _, e:=m.st.GetMessage(f.key,id); (e==nil)!=refused {t.Fatalf("row after action %v refused=%t",e,refused)}
                        }
                        p,e:=other.replySource(t.Context(),otherAPI,live(),f.key,id)
                        if e!=nil || p.Text!="DUMMY-HELD-OLD" {t.Fatalf("independent store denied: %v %v",p,e)}
                    }
                    p,e:=m.replySource(t.Context(),api,live(),f.key,id)
                    row,re:=m.st.GetMessage(f.key,id)
                    again,ae:=m.ReplySource(t.Context(),f.key,id)
                    quotes,qe:=m.st.FillReplyPreviews(t.Context(),f.key,[]store.Message{{PeerKey:f.key,MsgID:41,ReplyTo:id}})
                    if qe!=nil {t.Fatal(qe)}
                    t.Logf("immediate=%q err=%v row=%q rowerr=%v cached=%q cachederr=%v page=%q",p.Text,e,row.Text,re,again.Text,ae,quotes[id].Text)
                    if refused {
                        if e!=nil || p.Text=="" || re!=nil || ae!=nil || quotes[id].Text=="" {t.Fatal("refusal must not retire source")}
                    } else if !errors.Is(e,ErrReplySourceGone) || p.Text!="" || re==nil || ae==nil || again.Text!="" || quotes[id].Text!="" {
                        t.Fatal("committed dialog removal accepted an older held quote source")
                    }
                })
            }
        }
    }
}
