package tg

import (
	"bytes"
	"context"
	"testing"
	"time"
)

// The proof workflow inserts only a deterministic scheduling hook immediately
// after the real OpenStream map lookup; no return value or ownership is mocked.
var dot33BeforeStreamReuse func(*MediaStream)

func TestDot33StreamReuseLiveControl(t *testing.T) {
	const size = 2 * streamPart
	m, _ := mediaFileFixture(t, make([]byte, size))
	s := newStreamForTest(t, m, "user:1", 7, "play-A", size, nil)
	defer s.release()
	defer s.Close()
	body := bytes.Repeat([]byte{0x41}, int(streamPart))
	if _, err := (&streamWriter{s:s}).WriteAt(body, 0); err != nil { t.Fatal(err) }
	got, err := m.OpenStream("user:1", 7, "play-B")
	if err != nil || got != s { t.Fatalf("ordinary reuse got %p err=%v",got,err) }
	if _, stopped := m.PauseStream("user:1",7,"play-A"); stopped { t.Fatal("old play stopped current") }
	p := make([]byte,8)
	if n, err := got.ReadAt(context.Background(),p,0); err != nil || n != len(p) || !bytes.Equal(p,body[:8]) {
		t.Fatalf("ordinary current bytes=%x n=%d err=%v",p,n,err)
	}
}

func TestDot33StreamReuseAfterRetirement(t *testing.T) {
	const size = 2 * streamPart
	m, _ := mediaFileFixture(t, make([]byte, size))
	old := newStreamForTest(t,m,"user:1",7,"play-A",size,nil)
	defer old.release()
	defer old.Close()
	if _, err := (&streamWriter{s:old}).WriteAt(bytes.Repeat([]byte{0x41},int(streamPart)),0); err != nil { t.Fatal(err) }
	lookup := make(chan *MediaStream,1)
	resume := make(chan struct{})
	dot33BeforeStreamReuse = func(s *MediaStream) { lookup <- s; <-resume }
	defer func(){ dot33BeforeStreamReuse=nil }()
	type answer struct { s *MediaStream; err error }
	done := make(chan answer,1)
	go func(){ s,err := m.OpenStream("user:1",7,"play-B"); done<-answer{s,err} }()
	select {
	case got := <-lookup:
		if got!=old { close(resume); t.Fatal("lookup did not capture A") }
	case <-time.After(5*time.Second):
		close(resume); t.Fatal("lookup barrier not reached")
	}
	if present,stopped := m.PauseStream("user:1",7,"play-A"); !stopped || present!=streamPart {
		close(resume); t.Fatalf("pause A: %d %v",present,stopped)
	}
	// Install a distinct local producer C before allowing B's old lookup to
	// continue. The new pointer and bytes must not be overwritten by A.
	replacement := newStreamForTest(t,m,"user:1",7,"play-C",size,nil)
	defer replacement.release()
	defer replacement.Close()
	want := bytes.Repeat([]byte{0x43},int(streamPart))
	if _,err:=(&streamWriter{s:replacement}).WriteAt(want,0);err!=nil{close(resume);t.Fatal(err)}
	close(resume)
	var got answer
	select {
	case got=<-done:
	case <-time.After(5*time.Second):t.Fatal("reopen did not resolve")
	}
	p:=make([]byte,8)
	n,currentErr:=replacement.ReadAt(context.Background(),p,0)
	if currentErr!=nil||n!=len(p)||!bytes.Equal(p,want[:8])||m.streamFor(old.cacheID)!=replacement{
		t.Fatalf("replacement current bytes=%x n=%d err=%v",p,n,currentErr)
	}
	if got.err==nil && got.s==old {
		b:=make([]byte,8)
		readN,readErr:=got.s.ReadAt(context.Background(),b,0)
		t.Fatalf("OpenStream returned retired A as successful B: read n=%d err=%v; current C bytes=%x",readN,readErr,p)
	}
	if got.err==nil && got.s==nil {t.Fatal("successful reopen returned nil")}
}
