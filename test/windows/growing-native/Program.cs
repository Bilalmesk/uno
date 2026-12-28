using System.Text.Json;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
using System.Net.Http;
using System.Diagnostics;

class Program {
 static int result = 1;
 static readonly HttpClient Http = new(){Timeout=TimeSpan.FromSeconds(30)};
 static void Need(bool c,string msg){if(!c)throw new Exception(msg);}
 static async Task<JsonElement> Get(string url)=>JsonDocument.Parse(await Http.GetStringAsync(url)).RootElement.Clone();
 static async Task<JsonElement> Eval(WebView2 w,string js)=>JsonDocument.Parse(await w.ExecuteScriptAsync(js)).RootElement.Clone();
 static async Task<JsonElement> Until(Func<Task<JsonElement>> sample,Func<JsonElement,bool> pred,int ms=20000){
  var timer=Stopwatch.StartNew();
  while(timer.ElapsedMilliseconds<ms){var v=await sample();if(pred(v))return v;await Task.Delay(100);}
  throw new Exception("condition timed out");
 }
 static async Task Run(WebView2 w,string[] args){
  string baseUrl=args[0].Trim();
  var urls=await Get(baseUrl+"/info");
  await w.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null,Path.Combine(Path.GetTempPath(),"grow-webview-"+Guid.NewGuid())));
  Console.WriteLine("WebView2 runtime "+w.CoreWebView2.Environment.BrowserVersionString);
  var receipts=new List<object>();string current="";
  bool got206=false,gotRange=false;
  await w.CoreWebView2.CallDevToolsProtocolMethodAsync("Network.enable","{}");
  w.CoreWebView2.AddWebResourceRequestedFilter("http://127.0.0.1:*/*",CoreWebView2WebResourceContext.All);
  w.CoreWebView2.WebResourceRequested+=(s,e)=>{
   if(e.Request.Uri!=current)return;
   string range=e.Request.Headers.Contains("Range")?e.Request.Headers.GetHeader("Range"):"(none)";
   gotRange|=range.StartsWith("bytes=");receipts.Add(new {request=range});
  };
  w.CoreWebView2.WebResourceResponseReceived+=(s,e)=>{
   if(e.Request.Uri!=current)return;
   string range=e.Response.Headers.Contains("Content-Range")?e.Response.Headers.GetHeader("Content-Range"):"(none)";
   got206|=e.Response.StatusCode==206;
   receipts.Add(new {status=e.Response.StatusCode,range});
  };
  // Actual native WebView2, visible WinForms control, local synthetic media only.
  foreach(var id in new[]{"fast","tail"}){
   current=urls.GetProperty(id).GetString()!;receipts.Clear();got206=gotRange=false;
   var nav=new TaskCompletionSource<bool>();
   EventHandler<CoreWebView2NavigationCompletedEventArgs>? handler=null;
   handler=(s,e)=>{w.CoreWebView2.NavigationCompleted-=handler;nav.TrySetResult(e.IsSuccess);};
   w.CoreWebView2.NavigationCompleted+=handler;w.CoreWebView2.Navigate(baseUrl);
   Need(await nav.Task.WaitAsync(TimeSpan.FromSeconds(15)),"fixture navigation failed");
   await Eval(w,"(()=>{let v=document.querySelector('video');window.framesSeen=[];let frame=(now,m)=>{framesSeen.push({time:m.mediaTime,frames:m.presentedFrames,width:m.width,height:m.height});v.requestVideoFrameCallback(frame)};v.requestVideoFrameCallback(frame);v.src="+JsonSerializer.Serialize(current)+";v.play().catch(e=>window.playError=String(e));return true})()");
   async Task<JsonElement> Stats()=>(await Get(baseUrl+"/stats")).GetProperty(id);
   async Task<JsonElement> Frame()=>await Eval(w,"framesSeen.find(x=>x.frames>0&&x.time>0&&x.width>0)||null");
   if(id=="fast"){
    JsonElement frame;
    try{frame=await Until(Frame,v=>v.ValueKind==JsonValueKind.Object);}
    catch {Console.WriteLine("no fast decoded frame: "+await Eval(w,"(()=>{let v=document.querySelector('video');return {error:v.error?.message,code:v.error?.code,playError:window.playError,ready:v.readyState,network:v.networkState,canPlay:v.canPlayType('video/mp4; codecs=avc1.64001f')}})()")+" stats "+await Stats()+" receipts "+JsonSerializer.Serialize(receipts));throw;}
    var st=await Stats();
    Console.WriteLine("fast decoded before release "+JsonSerializer.Serialize(new{frame,st,receipts}));
    Need(!st.GetProperty("released").GetBoolean()&&st.GetProperty("ready").GetInt64()<st.GetProperty("size").GetInt64(),"final bytes were not held");
    Need(got206&&gotRange,"actual native range/206 not seen");
   }else{
    await Until(Stats,v=>v.GetProperty("blocked").GetInt64()>0);
    await Task.Delay(2500);var st=await Stats();var frames=await Eval(w,"framesSeen");
    Console.WriteLine("tail index held "+JsonSerializer.Serialize(new{st,frames=frames.GetArrayLength(),receipts}));
    Need(!st.GetProperty("released").GetBoolean()&&frames.GetArrayLength()==0,"tail index decoded while held");
   }
   await Http.GetStringAsync(baseUrl+"/release?id="+id);
   var state=await Until(Frame,v=>v.ValueKind==JsonValueKind.Object);
   await Eval(w,"(()=>{let v=document.querySelector('video');v.currentTime=v.duration-0.5;return true})()");
   var ending=await Until(()=>Eval(w,"framesSeen.find(x=>x.time>document.querySelector('video').duration-1)||null"),x=>x.ValueKind==JsonValueKind.Object);
   var bytes=await Http.GetByteArrayAsync(current);Need(bytes.SequenceEqual(await File.ReadAllBytesAsync(args[id=="fast"?1:2])),"full bytes mismatch");
   Console.WriteLine(id+" after release "+JsonSerializer.Serialize(new{state,ending,bytes=bytes.Length,receipts}));
  }
  using var cts=new CancellationTokenSource();
  var cancel=Http.GetAsync(urls.GetProperty("cancel").GetString()!,cts.Token);
  async Task<JsonElement> CancelStats()=>(await Get(baseUrl+"/stats")).GetProperty("cancel");
  await Until(CancelStats,v=>v.GetProperty("blocked").GetInt64()>0);
  cts.Cancel();try{await cancel;}catch(OperationCanceledException){}
  var done=await Until(CancelStats,v=>v.GetProperty("cancelled").GetInt64()>0);
  Need(!done.GetProperty("released").GetBoolean(),"abort was after release");
  Console.WriteLine("held cancellation observed at producer "+done);
 }
 [STAThread] static int Main(string[] args){
  ApplicationConfiguration.Initialize();
  using var form=new Form{Width=1000,Height=700,Text="Disposable native media fixture"};
  using var web=new WebView2{Dock=DockStyle.Fill};form.Controls.Add(web);
  form.Shown+=async(s,e)=>{try{await Run(web,args);result=0;}catch(Exception ex){Console.Error.WriteLine(ex);}finally{form.Close();}};
  Application.Run(form);return result;
 }
}
