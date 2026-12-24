// Synthetic fixture core for native clipboard verification only. No Telegram client,
// no real credentials or file operations beyond fixed markers in the owned lab.
package main

import (
 "bufio"
 "bytes"
 "encoding/base64"
 "encoding/json"
 "image"
 "image/color"
 "image/jpeg"
 "image/png"
 "net/url"
 "os"
 "path/filepath"
 "strconv"
 "time"
)

type request struct {
 ID int64 `json:"id"`
 Path string `json:"path"`
 Body json.RawMessage `json:"body"`
 Scope string `json:"account_scope"`
}
const scope = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
func main() {
 dir := os.Getenv("UNO_STUB_DIR")
 if dir == "" { panic("fixture directory required") }
 now := time.Now().Unix()
 out := bufio.NewWriter(os.Stdout)
 scanner := bufio.NewScanner(os.Stdin)
 scanner.Buffer(make([]byte,0,64*1024),8*1024*1024)
 for scanner.Scan() {
  var r request
  if json.Unmarshal(scanner.Bytes(), &r)!=nil { continue }
  u,err:=url.Parse(r.Path)
  if err!=nil { continue }
  status:=200
  var body any = map[string]any{"ok":true}
  switch u.Path {
  case "/api/accounts/bootstrap":
   body=map[string]any{"active":"primary","scope":scope,"profiles":[]map[string]string{{"id":"primary","label":"Fixture"}}}
  case "/api/state":
   body=map[string]any{"state":"ready","configured":true,"has_api_id":true,"self":map[string]any{"id":99,"first_name":"Fixture"}}
  case "/api/dialogs":
   body=map[string]any{"dialogs":[]any{map[string]any{"peer":peer(),"dialog":map[string]any{"peer_key":"user:1","unread":0,"top_message":504,"order_ts":now,"read_inbox":504}}}}
  case "/api/messages":
   body=map[string]any{"messages":messages(now),"peers":map[string]any{"user:1":peer()},"read_outbox":504,"read_inbox":504}
  case "/api/avatar-b64":
   body=map[string]any{"mime":"image/png","data":picture(false,false)}
  case "/api/media-b64":
   id,_:=strconv.Atoi(u.Query().Get("id"))
   isJPEG:=id==502
   mime:="image/png"
   if isJPEG { mime="image/jpeg" }
   thumb:=u.Query().Get("thumb")=="1"
   mode:="full"
   if thumb { mode="thumb" }
   if id>=501 && id<=504 {
    if err:=os.WriteFile(filepath.Join(dir,"media-"+strconv.Itoa(id)+"-"+mode),[]byte("1"),0o600);err!=nil { panic(err) }
   }
   body=map[string]any{"mime":mime,"data":picture(isJPEG,thumb)}
  case "/api/message-protection":
   if err:=os.WriteFile(filepath.Join(dir,"protection-request"),[]byte("1"),0o600);err!=nil { panic(err) }
   var req struct { Peer string `json:"peer"`; MsgID int `json:"msg_id"` }
   if r.Scope!=scope || json.Unmarshal(r.Body,&req)!=nil || req.Peer!="user:1" || req.MsgID<501 || req.MsgID>504 {
    status=403;body=map[string]any{"state":"unknown"}
   } else {
    verdict:="allowed"
    if req.MsgID==503 { verdict="protected" }
    if req.MsgID==504 { verdict="unknown" }
    if err:=os.WriteFile(filepath.Join(dir,"verdict-"+strconv.Itoa(req.MsgID)),[]byte(verdict),0o600);err!=nil { panic(err) }
    body=map[string]any{"state":verdict}
   }
  }
  raw,_:=json.Marshal(map[string]any{"id":r.ID,"status":status,"body":body,"account_scope":r.Scope})
  out.Write(raw);out.WriteByte('\n');out.Flush()
 }
}
func peer() map[string]any { return map[string]any{"key":"user:1","kind":"user","id":1,"title":"Fixture peer"} }
func messages(now int64) []any {
 rows:=[]any{}
 for id:=501;id<=504;id++ {
  rows=append(rows,map[string]any{"peer_key":"user:1","msg_id":id,"sender_key":"user:1","ts":now-int64(504-id),"media_kind":"photo","media_json":"{\"w\":96,\"h\":64}","photo_revision":"fixture-"+strconv.Itoa(id),"noforwards":"unknown","text":""})
 }
 return rows
}
func picture(isJPEG, thumb bool) string {
 w,h:=96,64
 a,b:=color.RGBA{R:200,G:40,B:70,A:255},color.RGBA{R:40,G:180,B:200,A:255}
 if thumb { w,h=48,32; a,b=color.RGBA{R:90,G:130,B:230,A:255},color.RGBA{R:230,G:190,B:30,A:255} }
 img:=image.NewRGBA(image.Rect(0,0,w,h))
 for y:=0;y<h;y++ { for x:=0;x<w;x++ {
  c:=a
  if x>=w/2 { c=b }
  img.Set(x,y,c)
 }}
 var buf bytes.Buffer
 if isJPEG { _=jpeg.Encode(&buf,img,&jpeg.Options{Quality:95}) } else { _=png.Encode(&buf,img) }
 return base64.StdEncoding.EncodeToString(buf.Bytes())
}
