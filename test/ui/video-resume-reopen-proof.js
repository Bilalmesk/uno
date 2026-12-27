const assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'],headless:'new',defaultViewport:{width:1100,height:760}});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));const wait=async(fn,label)=>{for(let i=0;i<300;i++){if(await fn())return;await sleep(25)}throw Error('timeout '+label)};
try{for(const locale of ['en','ar']){
 const p=await b.newPage();await p.evaluateOnNewDocument(l=>localStorage.setItem('uno-lang',l),locale);let stored={position:754,duration:1800},reads=[],writes=[],held=null,hold=false;const errors=[];
 p.on('pageerror',e=>errors.push(String(e)));await p.setRequestInterception(true);
 const reply=(req,body)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
 const commit=entry=>{stored=entry.payload.position>=3&&entry.payload.position<1790?{position:entry.payload.position,duration:1800}:null;return reply(entry.req,{saved:true})};
 p.on('request',req=>{if(new URL(req.url()).pathname!='/api/playback')return req.continue();if(req.method()==='GET'){const snapshot=stored||{position:0,duration:0};reads.push(stored);return setTimeout(()=>reply(req,snapshot),750)}const entry={req,payload:JSON.parse(req.postData())};writes.push(entry.payload);if(hold&&!held&&entry.payload.position>=3){held=entry;return}return commit(entry)});
 await p.goto('http://127.0.0.1:8907/#peer=user:1',{waitUntil:'networkidle2'});
 const open=async()=>{await p.click('.msg[data-id="412"] .play.video');await p.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);await p.evaluate(()=>{const v=document.querySelector('#player-video');v.pause();if(!v.dataset.proofClock){v.dataset.proofClock='1';v.addEventListener('play',()=>v.pause())}window.__time=0;Object.defineProperty(v,'duration',{configurable:true,get:()=>1800});Object.defineProperty(v,'currentTime',{configurable:true,get:()=>window.__time,set:x=>{window.__time=Number(x)||0}});});await sleep(150)};
 const close=async()=>{await p.keyboard.press('Escape');await p.waitForFunction(()=>!document.querySelector('#player').open)};
 // GET may apply before fake clock is installed, so hold a true saved place and make initial visual control explicit by reopening.
 await open();await close();await sleep(200);stored={position:754,duration:1800};await open();
 await p.waitForFunction(()=>!document.querySelector('#player-resumed').hidden);
 await p.evaluate(()=>{window.__time=754;document.querySelector('#player-video').dispatchEvent(new Event('play'))});hold=true;
 await p.evaluate(()=>document.querySelector('#player-video').dispatchEvent(new Event('pause')));await wait(()=>held,'held save');
 await p.click('#player-start-over');await close();const before=reads.length;
 await open();await sleep(250);const prematureBeforeTimeout=reads.length-before;
 await sleep(6200);
 const afterTimeout=reads.length-before;const visible=await p.evaluate(()=>!document.querySelector('#player-resumed').hidden);const at=await p.evaluate(()=>window.__time);
 hold=false;await commit(held);await wait(()=>stored===null,'clear drained');
 console.log(JSON.stringify({locale,prematureBeforeTimeout,afterTimeout,at,visible,stored,errors}));
 assert.equal(prematureBeforeTimeout,0,'same-video reopen initially waits');
 assert.equal(afterTimeout,0,'pending explicit clear forbids stale read even after bounded timeout');assert.equal(at,0);assert.equal(visible,false);
 assert.deepEqual(errors,[]);await close();await p.close();
}}finally{await b.close()}
})().catch(e=>{console.error(e);process.exit(1)});
