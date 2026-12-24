package store

import "testing"

func TestHiddenOriginalQuotePreview(t *testing.T) {
	st, err := Open(t.TempDir()+"/quote.db")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	const peer="channel:700"
	const other="channel:701"
	if err:=st.UpsertPeer(Peer{Key:"user:7",Kind:"user",ID:7,Title:"Synthetic Sender"}); err!=nil {
		t.Fatal(err)
	}
	for _, m:=range []Message{
		{PeerKey:peer,MsgID:10,SenderKey:"user:7",TS:100,Text:"SYNTHETIC-HIDDEN-QUOTE"},
		{PeerKey:other,MsgID:10,SenderKey:"user:7",TS:100,Text:"SYNTHETIC-OTHER"},
	} {
		if err:=st.UpsertMessage(m); err!=nil { t.Fatal(err) }
	}
	page:=[]Message{{PeerKey:peer,MsgID:11,TS:200,ReplyTo:10}}
	read:=func() map[int]ReplyPreview {
		t.Helper()
		got,err:=st.FillReplyPreviews(t.Context(),peer,page)
		if err!=nil { t.Fatal(err) }
		return got
	}
	if got:=read()[10]; got.Text!="SYNTHETIC-HIDDEN-QUOTE" || got.Name!="Synthetic Sender" {
		t.Fatalf("visible positive control failed: %+v",got)
	}
	if ok,err:=st.HideMessage(peer,10,true); err!=nil || !ok { t.Fatalf("hide %v %v",ok,err) }
	got:=read()
	if _,ok:=got[10]; ok {
		t.Errorf("unrequested hidden-original preview was returned: %+v",got[10])
	}
	if original,err:=st.GetMessage(peer,10); err!=nil || !original.Hidden || original.Text!="SYNTHETIC-HIDDEN-QUOTE" {
		t.Fatalf("deliberate exact lookup lost original: %+v %v",original,err)
	}
	if ok,err:=st.HideMessage(peer,10,false); err!=nil || !ok { t.Fatalf("unhide %v %v",ok,err) }
	if got:=read()[10]; got.Text!="SYNTHETIC-HIDDEN-QUOTE" {
		t.Fatalf("explicit unhide positive control failed: %+v",got)
	}
}
