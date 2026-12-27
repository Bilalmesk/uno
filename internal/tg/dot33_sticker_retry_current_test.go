package tg

import (
 "context"
 "fmt"
 "testing"
 "bytes"
 "sync/atomic"

 "github.com/gotd/td/bin"
 "github.com/gotd/td/telegram"
 "github.com/gotd/td/tg"
 "github.com/gotd/td/tgerr"
 "uno/internal/store"
)

func TestDot33StickerRetryCases(t *testing.T) {
 for _, mode := range []string{"changed", "invalid", "unchanged", "removed", "wrong-set", "other-error", "retry-refused", "empty-ref"} {
  t.Run(mode,func(t *testing.T) {
   const id, sid = int64(902),int64(91)
   lists,sends:=0,0
   var ids []int64
   var refs [][]byte
   mock:=telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc{return func(_ context.Context,in bin.Encoder,out bin.Decoder)error{
    switch req:=in.(type){
    case *tg.MessagesGetAllStickersRequest:
     out.(*tg.MessagesAllStickersBox).AllStickers=&tg.MessagesAllStickers{Sets:[]tg.StickerSet{{ID:sid,AccessHash:9,Count:1}}}
    case *tg.MessagesGetStickerSetRequest:
     lists++
     d:=stickerDocument(id,"image/webp")
     d.FileReference=[]byte("old")
     s:=tg.StickerSet{ID:sid,AccessHash:9,Count:1}
     docs:=[]tg.DocumentClass{d}
     if lists>1 {
      d.FileReference=[]byte("new")
      switch mode {case "unchanged": d.FileReference=[]byte("old");case "removed": docs=[]tg.DocumentClass{stickerDocument(id+1,"image/webp")};case "wrong-set":s.ID=sid+1;case "empty-ref":d.FileReference=nil}
     }
     out.(*tg.MessagesStickerSetBox).StickerSet=&tg.MessagesStickerSet{Set:s,Documents:docs}
    case *tg.MessagesSendMediaRequest:
     sends++
     d:=req.Media.(*tg.InputMediaDocument).ID.(*tg.InputDocument)
     ids=append(ids,d.ID); refs=append(refs,append([]byte(nil),d.FileReference...))
     typ:="FILE_REFERENCE_EXPIRED"
     if mode=="invalid"{typ="FILE_REFERENCE_INVALID"}
     if mode=="other-error"{typ="CHAT_WRITE_FORBIDDEN"}
     if sends==1||mode=="retry-refused" {return &tgerr.Error{Code:400,Type:typ,Message:typ}}
     out.(*tg.UpdatesBox).Updates=&tg.Updates{}
    default:return fmt.Errorf("unexpected RPC %T",in)
    };return nil
   }})
   m:=stickerTestManager(t,mock)
   if err:=m.st.UpsertPeer(store.Peer{Key:"user:32",ID:32,Kind:store.KindUser,AccessHash:17});err!=nil{t.Fatal(err)}
   if _,err:=m.StickerPacks(t.Context());err!=nil{t.Fatal(err)}
   if _,err:=m.Stickers(t.Context(),sid);err!=nil{t.Fatal(err)}
   _,err:=m.SendSticker(t.Context(),"user:32",id,false)
   t.Logf("mode=%s sends=%d lists=%d ids=%v refs=%q success=%v",mode,sends,lists,ids,refs,err==nil)
   if mode=="removed" { if _,ok:=m.stickerByID(id);ok{t.Errorf("omitted document still cached")}}
   wantS,wantL:=1,2;wantSuccess:=false
   if mode=="changed"||mode=="invalid"||mode=="retry-refused"{wantS=2;wantSuccess=mode!="retry-refused"}
   if mode=="other-error"{wantL=1}
   if sends!=wantS||lists!=wantL||(err==nil)!=wantSuccess{t.Errorf("unexpected send/list/success")}
   if sends==2&&(ids[1]!=id||!bytes.Equal(refs[1],[]byte("new"))){t.Errorf("wrong retry identity")}
  })
 }
}

func TestDot33StickerRetryRetirement(t *testing.T) {
 for _,mode:=range []string{"ordinary","cancelled","client-retired"} {
 t.Run(mode,func(t *testing.T){
  const id,sid=int64(902),int64(91)
  var listings,sends atomic.Int32
  entered,release:=make(chan struct{}),make(chan struct{})
  var attempts []int64
  mock:=telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc {return func(_ context.Context,in bin.Encoder,out bin.Decoder)error {
   switch req:=in.(type) {
   case *tg.MessagesGetAllStickersRequest:
    out.(*tg.MessagesAllStickersBox).AllStickers=&tg.MessagesAllStickers{Sets:[]tg.StickerSet{{ID:sid,AccessHash:9,Count:1}}}
   case *tg.MessagesGetStickerSetRequest:
    n:=listings.Add(1)
    d:=stickerDocument(id,"image/webp"); d.FileReference=[]byte("old")
    if n>1 {close(entered);<-release;d.FileReference=[]byte("new")}
    out.(*tg.MessagesStickerSetBox).StickerSet=&tg.MessagesStickerSet{Set:tg.StickerSet{ID:sid,AccessHash:9,Count:1},Documents:[]tg.DocumentClass{d}}
   case *tg.MessagesSendMediaRequest:
    attempts=append(attempts,req.RandomID)
    if sends.Add(1)==1 {return &tgerr.Error{Code:400,Type:"FILE_REFERENCE_EXPIRED",Message:"FILE_REFERENCE_EXPIRED"}}
    out.(*tg.UpdatesBox).Updates=&tg.Updates{}
   default:return fmt.Errorf("unexpected RPC %T",in)
   };return nil
  }})
  m:=stickerTestManager(t,mock)
  if err:=m.st.UpsertPeer(store.Peer{Key:"user:32",ID:32,Kind:store.KindUser,AccessHash:17});err!=nil{t.Fatal(err)}
  if _,err:=m.StickerPacks(t.Context());err!=nil{t.Fatal(err)}
  if _,err:=m.Stickers(t.Context(),sid);err!=nil{t.Fatal(err)}
  ctx,cancel:=context.WithCancel(t.Context());defer cancel()
  done:=make(chan error,1)
  go func(){_,err:=m.SendSticker(ctx,"user:32",id,true);done<-err}()
  <-entered
  if mode=="cancelled"{cancel()}
  if mode=="client-retired"{m.mu.Lock();m.client=nil;m.mu.Unlock()}
  close(release)
  err:=<-done
  t.Logf("mode=%s sends=%d pack-listings=%d randomIDs=%v success=%v",mode,sends.Load(),listings.Load(),attempts,err==nil)
  if mode=="ordinary"{if sends.Load()!=2||err!=nil||len(attempts)!=2||attempts[0]!=attempts[1]{t.Error("legitimate retry changed identity or did not send once")}}else{if sends.Load()!=1||err==nil{t.Error("retired or cancelled request attempted a second send")}}
 })
 }
}

func TestDot33StickerRetryReturnedDocument(t *testing.T) {
 for _,mode:=range []string{"omitted","superseded"}{
 t.Run(mode,func(t *testing.T){
  const id,sid=int64(902),int64(91)
  var listings,sends atomic.Int32
  entered,release:=make(chan struct{}),make(chan struct{})
  mock:=telegram.MiddlewareFunc(func(_ tg.Invoker) telegram.InvokeFunc{return func(_ context.Context,in bin.Encoder,out bin.Decoder)error{
   switch in.(type){
   case *tg.MessagesGetAllStickersRequest:
    out.(*tg.MessagesAllStickersBox).AllStickers=&tg.MessagesAllStickers{Sets:[]tg.StickerSet{{ID:sid,AccessHash:9,Count:1}}}
   case *tg.MessagesGetStickerSetRequest:
    n:=listings.Add(1);set:=tg.StickerSet{ID:sid,AccessHash:9,Count:1}
    d:=stickerDocument(id,"image/webp");d.FileReference=[]byte("old")
    if n==2{
      close(entered);<-release
      if mode=="omitted"{d=stickerDocument(id+1,"image/webp");set.Count=2}else{d.FileReference=[]byte("intermediate")}
    }else if n>=3{d.FileReference=[]byte("new")}
    out.(*tg.MessagesStickerSetBox).StickerSet=&tg.MessagesStickerSet{Set:set,Documents:[]tg.DocumentClass{d}}
   case *tg.MessagesSendMediaRequest:
    if sends.Add(1)==1{return &tgerr.Error{Code:400,Type:"FILE_REFERENCE_EXPIRED",Message:"FILE_REFERENCE_EXPIRED"}}
    out.(*tg.UpdatesBox).Updates=&tg.Updates{}
   default:return fmt.Errorf("unexpected RPC %T",in)
   };return nil
  }})
  m:=stickerTestManager(t,mock)
  if err:=m.st.UpsertPeer(store.Peer{Key:"user:32",ID:32,Kind:store.KindUser,AccessHash:17});err!=nil{t.Fatal(err)}
  if _,err:=m.StickerPacks(t.Context());err!=nil{t.Fatal(err)}
  if _,err:=m.Stickers(t.Context(),sid);err!=nil{t.Fatal(err)}
  done:=make(chan error,1)
  go func(){_,err:=m.SendSticker(t.Context(),"user:32",id,false);done<-err}()
  <-entered
  _,freshErr:=m.Stickers(t.Context(),sid)
  close(release)
  err:=<-done
  cached,ok:=m.stickerByID(id)
  t.Logf("mode=%s sends=%d lists=%d cache=%v ref=%s success=%v",mode,sends.Load(),listings.Load(),ok,cached.FileRef,err==nil)
  if freshErr!=nil||!ok||cached.FileRef!="bmV3" {t.Fatal("newer document not preserved")}
  if sends.Load()!=1||err==nil{t.Error("refresh substituted cache or superseded response for its own current document")}
 })
 }
}
