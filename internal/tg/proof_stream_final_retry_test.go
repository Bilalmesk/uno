package tg

import (
 "context"
 "errors"
 "sync"
 "sync/atomic"
 "testing"
 "time"

 "github.com/gotd/td/telegram/downloader"
 "github.com/gotd/td/tg"
)

// The first two synthetic builders fail immediately. The third is held on a
// local channel; it cannot return until the fixture deliberately releases it.
func TestProofFinalAttemptObserved(t *testing.T){
 s:=newTestStream(t,2*streamPart)
 s.waiting=make([]int,2)
 thirdStarted:=make(chan struct{})
 thirdReleased:=make(chan struct{})
 thirdFinished:=make(chan struct{})
 var releaseOnce sync.Once
 release:=func(){releaseOnce.Do(func(){close(thirdReleased)})}
 defer release()
 var attempts atomic.Int32
 s.build=func(tg.InputFileLocationClass)(*downloader.Builder,error){
  n:=attempts.Add(1)
  if n==3 {
   close(thirdStarted)
   <-thirdReleased
   close(thirdFinished)
  }
  return nil,errors.New("synthetic local fetch failure")
 }
 ctx,cancel:=context.WithTimeout(context.Background(),4*time.Second)
 defer cancel()
 result:=make(chan error,1)
 go func(){result<-s.ensure(ctx,0,8)}()
 select {
 case <-thirdStarted:
 case <-time.After(2*time.Second):t.Fatal("third synthetic attempt did not start")
 }
 returned:=false
 select {
 case err:=<-result:
  t.Logf("ensure returned while third attempt was deliberately held: %v",err)
  returned=true
 case <-time.After(150*time.Millisecond):
  t.Log("ensure still waiting for held third attempt")
 }
 select{case <-thirdFinished:t.Fatal("held third attempt finished without release");default:}
 release()
 select{case <-thirdFinished:case <-time.After(time.Second):t.Fatal("third attempt did not finish after release")}
 if !returned {
  select{case err:=<-result:if err==nil {t.Error("synthetic failure unexpectedly succeeded")}
   case <-time.After(time.Second):t.Fatal("ensure did not return after third failure")}
 }
 deadline:=time.Now().Add(time.Second)
 for{
  s.mu.Lock()
  runs:=len(s.runs)
  s.mu.Unlock()
  if runs==0{break}
  if time.Now().After(deadline){t.Fatal("synthetic run did not retire")}
  time.Sleep(time.Millisecond)
 }
 t.Logf("attempts=%d, ensure returned before third completion=%t",attempts.Load(),returned)
 if returned{t.Error("ensure did not observe final attempt before returning")}
 if attempts.Load()!=3{t.Errorf("unexpected attempt count %d",attempts.Load())}
}
