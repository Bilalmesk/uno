const assert=require('node:assert/strict');
const http=require('http'),fs=require('fs'),path=require('path');
const puppeteer=require('puppeteer-core');
const ROOT=path.resolve(__dirname,'../../web/static');
const requests=[];
const peer={key:'user:1',kind:'user',title:'Synthetic policy chat',contact:true};
const messages=[
 {peer_key:'user:1',msg_id:701,sender_key:'user:1',ts:1700000001,media_kind:'gif',media_json:'{"mime":"video/mp4","size":10000,"w":320,"h":180,"duration":2}'},
 {peer_key:'user:1',msg_id:702,sender_key:'user:1',ts:1700000002,media_kind:'voice',media_json:'{"mime":"audio/wav","duration":2,"size":16044}'},
];
const clip=Buffer.alloc(44+16000,128);
clip.write('RIFF',0);clip.writeUInt32LE(36+16000,4);clip.write('WAVEfmt ',8);
clip.writeUInt32LE(16,16);clip.writeUInt16LE(1,20);clip.writeUInt16LE(1,22);
clip.writeUInt32LE(8000,24);clip.writeUInt32LE(8000,28);clip.writeUInt16LE(1,32);
clip.writeUInt16LE(8,34);clip.write('data',36);clip.writeUInt32LE(16000,40);
const app=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1'),p=u.pathname;
 const json=(obj,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
 if(p==='/api/state')return json({state:'ready',configured:true,self:{id:99,first_name:'Synthetic'}});
 if(p==='/api/dialogs')return json({dialogs:[{peer,last:messages[1],dialog:{peer_key:'user:1',top_message:702,read_inbox:702,unread:0}}]});
 if(p==='/api/messages')return json({messages,peers:{'user:1':peer},read_inbox:702,next_before:0});
 if(p==='/api/media-b64'){
   requests.push({route:p,id:u.searchParams.get('id'),auto:u.searchParams.get('auto'),method:req.method});
   // Synthetic policy denies every automatic fetch. Never supply real media.
   return json({error:'Synthetic automatic policy refusal'},403);
 }
 if(p==='/api/play'){
   requests.push({route:p,id:u.searchParams.get('id'),auto:u.searchParams.get('auto'),method:req.method});
   return json({url:'http://127.0.0.1:'+req.socket.localPort+'/clip.wav',mime:'audio/wav',size:clip.length});
 }
 if(p==='/clip.wav'){res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':clip.length});return res.end(clip);}
 if(p==='/api/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.write(': open\n\n');return;}
 if(p==='/api/about')return json({name:'Uno',version:'dev',commit:'dev'});
 if(req.method==='POST'){req.resume();return json({});}
 const file=path.join(ROOT,p==='/'?'index.html':p.replace(/^\//,''));
 if(!file.startsWith(ROOT)||!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.writeHead(404);return res.end();}
 res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream'});fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
 try{
  for(const lang of ['en','ar']){
   requests.length=0;
   const ctx=await browser.createBrowserContext(),page=await ctx.newPage();
   await page.setViewport({width:lang==='en'?1000:390,height:760});
   await page.evaluateOnNewDocument(lang=>{
    localStorage.setItem('uno-lang',lang);
    window.policyVideoURLs=0;
    const create=URL.createObjectURL.bind(URL);
    URL.createObjectURL=b=>{if(b.type.startsWith('video/'))window.policyVideoURLs++;return create(b)};
   },lang);
   await page.goto('http://127.0.0.1:'+app.address().port+'/',{waitUntil:'domcontentloaded'});
   await page.waitForSelector('#chatlist [data-peer="user:1"]');
   await page.click('#chatlist [data-peer="user:1"]');
   await page.waitForFunction(()=>document.querySelector('.msg[data-id="701"] .inline-anim')?.dataset.state==='failed'&&voiceWaveQueue.running===0&&voiceWaveQueue.asked.size>0);
   assert.ok(requests.some(r=>r.route==='/api/media-b64'&&r.id==='701'&&r.auto==='1'),'viewport animation classified automatic');
   assert.ok(requests.some(r=>r.route==='/api/media-b64'&&r.id==='702'&&r.auto==='1'),'voice waveform classified automatic');
   assert.ok(requests.every(r=>r.route==='/api/media-b64'&&r.auto==='1'),'no manual/autoplay playback request before action');
   assert.equal(await page.evaluate(()=>window.policyVideoURLs),0,'refused animation creates no video URL');
   assert.equal(await page.$eval('.msg[data-id="702"] .wave',e=>e.classList.contains('is-empty')),true,'refused automatic wave stays empty');
   await page.focus('.msg[data-id="702"] .play');
   await page.keyboard.press('Enter');
   await page.waitForSelector('.msg[data-id="702"] audio');
   assert.equal(requests.filter(r=>r.route==='/api/play').length,1);
   assert.deepEqual(requests.find(r=>r.route==='/api/play'),{route:'/api/play',id:'702',auto:null,method:'GET'});
   assert.ok(requests.filter(r=>r.route==='/api/media-b64').every(r=>r.auto==='1'),'automatic classification never changed');
   console.log('ok',lang,JSON.stringify(requests));
   await ctx.close();
  }
 }finally{await browser.close();app.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
