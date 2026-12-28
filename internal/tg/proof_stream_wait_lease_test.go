package tg

import (
 "context"
 "fmt"
 "reflect"
 "testing"
 "time"
)

// Local synthetic streams only. Each case owns its contexts and file.
func TestProofMultiRunSweep(t *testing.T) {
 for _, orphan := range []int{0,1,2} {
  t.Run(fmt.Sprintf("orphan-%d",orphan),func(t *testing.T){
   s:=newTestStream(t,3*streamPart)
   s.waiting=make([]int,3)
   ctxs:=make([]context.Context,3)
   var cancels []context.CancelFunc
   for i:=0;i<3;i++ {
    ctx,cancel:=context.WithCancel(s.ctx)
    ctxs[i]=ctx
    cancels=append(cancels,cancel)
    s.runs=append(s.runs,streamRun{id:i+1,from:i,to:i+1,cancel:cancel})
    s.inflight[i]=true
    if i!=orphan {s.waiting[i]=1}
   }
   defer func(){for _,cancel:=range cancels {cancel()}}()
   s.mu.Lock()
   s.sweepOrphansLocked()
   var ids,want []int
   bits:=append([]bool(nil),s.inflight...)
   for _,run:=range s.runs{ids=append(ids,run.id)}
   s.mu.Unlock()
   var expectedBits []bool
   for i:=0;i<3;i++{
    expectedBits=append(expectedBits,i!=orphan)
    if i!=orphan{want=append(want,i+1)}
    if (ctxs[i].Err()!=nil)!=(i==orphan){t.Errorf("run %d cancellation=%v, want orphan=%v",i+1,ctxs[i].Err(),i==orphan)}
   }
   t.Logf("ids=%v wanted=%v inflight=%v wanted=%v",ids,want,bits,expectedBits)
   if !reflect.DeepEqual(ids,want){t.Errorf("live identities incorrect")}
   if !reflect.DeepEqual(bits,expectedBits){t.Errorf("inflight bits incorrect")}
  })
 }
}

func TestProofRetryCapReleasesWait(t *testing.T){
 s:=newTestStream(t,2*streamPart)
 s.waiting=make([]int,2)
 ctx,cancel:=context.WithTimeout(context.Background(),2*time.Second)
 defer cancel()
 err:=s.ensure(ctx,0,8)
 if err==nil{t.Fatal("no-network fetch unexpectedly succeeded")}
 deadline:=time.Now().Add(time.Second)
 for{
  s.mu.Lock()
  n:=len(s.runs)
  waits:=append([]int(nil),s.waiting...)
  s.mu.Unlock()
  if n==0 || time.Now().After(deadline){
   t.Logf("ensure error=%v remaining runs=%d waiting=%v",err,n,waits)
   if n!=0 || waits[0]!=0 || waits[1]!=0{t.Errorf("retired read retained ownership")}
   break
  }
  time.Sleep(time.Millisecond)
 }
}
