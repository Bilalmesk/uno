const puppeteer = require('puppeteer-core');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base=process.argv[2],pause=ms=>new Promise(r=>setTimeout(r,ms));
async function get(p){return (await fetch(base+p)).json()}
async function until(fn,ms=8000){let end=Date.now()+ms;while(Date.now()<end){let v=await fn();if(v)return v;await pause(100)}throw Error('timed out')}
(async()=>{
 const urls=await get('/info'),browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required']});
 try{
 for(const id of ['fast','tail']){
 const page=await browser.newPage(),receipt=[];
 page.on('request',r=>{if(r.url()===urls[id])receipt.push({request:r.headers().range||'(none)'})});
 page.on('response',r=>{if(r.url()===urls[id])receipt.push({status:r.status(),range:r.headers()['content-range'],length:r.headers()['content-length']})});
 await page.goto(base);await page.evaluate(url=>{let v=document.querySelector('video');window.framesSeen=[];let frame=(now,m)=>{framesSeen.push({time:m.mediaTime,frames:m.presentedFrames,width:m.width,height:m.height});v.requestVideoFrameCallback(frame)};v.requestVideoFrameCallback(frame);v.src=url;v.play().catch(e=>window.playError=String(e));},urls[id]);
 if(id==='fast'){
  const frame=await until(()=>page.evaluate(()=>framesSeen.find(x=>x.frames>0&&x.time>0&&x.width>0)),15000); const st=(await get('/stats'))[id];console.log('fast decoded before release',JSON.stringify({frame,st,receipt}));assert.equal(st.released,false);assert.ok(st.ready<st.size);assert.ok(receipt.some(x=>x.status===206&&x.range));
 }else{
  await until(async()=> (await get('/stats'))[id].blocked>0,15000);await pause(2500);const st=(await get('/stats'))[id],frames=await page.evaluate(()=>framesSeen);console.log('tail index held',JSON.stringify({st,frames:frames.length,receipt}));assert.equal(st.released,false);assert.equal(frames.length,0);
 }
 await fetch(base+'/release?id='+id);
 const state=await until(()=>page.evaluate(()=>framesSeen.find(x=>x.frames>0&&x.time>0&&x.width>0)),15000);
 await page.evaluate(()=>{let v=document.querySelector('video');v.currentTime=v.duration-0.5;});
 const ending=await until(()=>page.evaluate(()=>framesSeen.find(x=>x.time>document.querySelector('video').duration-1)),20000);
 const res=await fetch(urls[id]);assert.ok(res.ok);const bytes=Buffer.from(await res.arrayBuffer());assert.deepEqual(bytes,fs.readFileSync(process.argv[id==='fast'?3:4]));
 console.log(id+' after release',JSON.stringify({state,ending,bytes:bytes.length,receipt}));await page.close();
 }
 const ac=new AbortController(),pending=fetch(urls.cancel,{signal:ac.signal}).then(async r=>r.arrayBuffer()).catch(()=>null);
 await until(async()=> (await get('/stats')).cancel.blocked>0);ac.abort();await pending;const cancel=await until(async()=>{const st=(await get('/stats')).cancel;return st.cancelled>0&&st});assert.equal(cancel.released,false);console.log('held cancellation observed at producer',JSON.stringify(cancel));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
