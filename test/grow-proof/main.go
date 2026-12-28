package main
import("context";"encoding/json";"fmt";"io";"net";"net/http";"os";"sync";"sync/atomic";"uno/internal/stream")
type fixture struct{body []byte; ready int64; gate chan struct{}; once sync.Once; blocked,cancelled atomic.Int64; released atomic.Bool}
func (f *fixture) read(ctx context.Context,p []byte,off int64)(int,error){
 if off>=int64(len(f.body)){return 0,io.EOF}
 limit:=f.ready
 if !f.released.Load() && off>=limit { f.blocked.Add(1); select {case <-f.gate:case <-ctx.Done(): f.cancelled.Add(1);return 0,ctx.Err()} }
 if f.released.Load(){limit=int64(len(f.body))}
 if off+int64(len(p))>limit{p=p[:limit-off]}
 return copy(p,f.body[off:]),nil
}
func main(){
 s,err:=stream.New(nil);if err!=nil{panic(err)};defer s.Close()
 fs:=map[string]*fixture{};urls:=map[string]string{}
 for i,k:=range []string{"fast","tail","cancel"}{var b []byte;if i<2 {b,err=os.ReadFile(os.Args[i+1]);if err!=nil{panic(err)}} else { b=make([]byte,1<<20)}
 f:=&fixture{body:b,ready:int64(len(b)*55/100),gate:make(chan struct{})};if i==2{f.ready=0};fs[k]=f
 s.RegisterGrowing(k,stream.Growing{Size:int64(len(b)),Mime:"video/mp4",ReadAt:f.read});urls[k]=s.Mint(k)
 }
 mux:=http.NewServeMux()
 mux.HandleFunc("/",func(w http.ResponseWriter,r *http.Request){fmt.Fprint(w,"<!doctype html><title>Local fixture</title><video muted playsinline></video>")})
 mux.HandleFunc("/info",func(w http.ResponseWriter,r *http.Request){json.NewEncoder(w).Encode(urls)})
 mux.HandleFunc("/stats",func(w http.ResponseWriter,r *http.Request){out:=map[string]any{};for k,f:=range fs{out[k]=map[string]any{"size":len(f.body),"ready":f.ready,"released":f.released.Load(),"blocked":f.blocked.Load(),"cancelled":f.cancelled.Load()}};json.NewEncoder(w).Encode(out)})
 mux.HandleFunc("/release",func(w http.ResponseWriter,r *http.Request){f:=fs[r.URL.Query().Get("id")];if f==nil {http.NotFound(w,r);return};f.once.Do(func(){f.released.Store(true);close(f.gate)});fmt.Fprint(w,"ok")})
 ln,err:=net.Listen("tcp","127.0.0.1:0");if err!=nil{panic(err)}
 fmt.Println("http://"+ln.Addr().String());if err:=http.Serve(ln,mux);err!=nil{panic(err)}
}
