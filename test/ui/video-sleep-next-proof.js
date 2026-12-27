const assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'],headless:'new',defaultViewport:{width:1100,height:760}});
 const delay=ms=>new Promise(r=>setTimeout(r,ms));const wait=async(f,label)=>{for(let i=0;i<300;i++){if(await f())return;await delay(25)}throw Error('timeout '+label)};
 try{for(const locale of ['en','ar']){
 const p=await b.newPage();await p.evaluateOnNewDocument(l=>{localStorage.setItem('uno-lang',l);const nativeSet=window.setTimeout.bind(window),nativeClear=window.clearTimeout.bind(window);let timer=null;
 window.setTimeout=(cb,ms,...args)=>{if(ms!==900000)return nativeSet(cb,ms,...args);const id=nativeSet(cb,ms,...args);timer={id,cb,args};return id};
 window.clearTimeout=id=>{if(timer?.id===id)timer=null;return nativeClear(id)};
 window.__sleepPending=()=>!!timer;window.__fireSleep=()=>{if(!timer)return false;const t=timer;timer=null;nativeClear(t.id);t.cb(...t.args);return true};
 },locale);
 const next=[],plays=[],posts=[],reads=[],errors=[];let holdResume=false,stored={position:754,duration:1800};
 p.on('pageerror',e=>errors.push(String(e)));await p.setRequestInterception(true);const reply=(req,body)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
 p.on('request',req=>{const url=new URL(req.url());if(url.pathname==='/api/playback/next'){next.push(req);return}if(url.pathname==='/api/playback'){if(req.method()==='GET'){const e={req,snapshot:stored||{position:0,duration:0}};reads.push(e);if(!holdResume)return reply(req,e.snapshot);return}const x=JSON.parse(req.postData());posts.push(x);stored=x.position>=3&&x.position<1790?{position:x.position,duration:1800}:null;return reply(req,{saved:true})}if(url.pathname==='/api/play')plays.push(url.searchParams.get('id'));return req.continue()});
 await p.goto('http://127.0.0.1:8907/#peer=user:1',{waitUntil:'networkidle2'});
 const open=async()=>{await p.click('.msg[data-id="412"] .play.video');await p.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);await p.evaluate(()=>{const v=document.querySelector('#player-video');v.pause();window.__time=0;Object.defineProperty(v,'duration',{configurable:true,get:()=>1800});Object.defineProperty(v,'currentTime',{configurable:true,get:()=>window.__time,set:x=>{window.__time=Number(x)||0}})});await delay(150)};
 const setTimer=async()=>{await p.click('#player-sleep');await p.click('#player-sleep-menu button[data-minutes="15"]');assert.equal(await p.evaluate(()=>window.__sleepPending()),true);assert.equal(await p.$eval('#player-sleep',n=>n.classList.contains('is-set')),true)};
 const close=async()=>{await p.keyboard.press('Escape');await p.waitForFunction(()=>!document.querySelector('#player').open);await delay(150)};
 const nextAnswer={next:{id:413,episode:2,season:1,quality:'1080p',title:'Dummy',series:'Dummy'}};
 // Sleep fires while an end-triggered next lookup is pending.
 holdResume=true;await open();await wait(()=>reads.length===1,'held resume');await reply(reads[0].req,{position:754,duration:1800});await wait(async()=>await p.evaluate(()=>window.__time===754),'resume');
 await setTimer();await p.evaluate(()=>{window.__time=1800;document.querySelector('#player-video').dispatchEvent(new Event('ended'))});await wait(()=>next.length===1,'next GET');
 assert.equal(await p.evaluate(()=>window.__fireSleep()),true);await wait(async()=>await p.$eval('#player-sleep',n=>!n.classList.contains('is-set')),'timer off');
 await reply(next[0],nextAnswer);await delay(5600);
 const afterSleep=await p.evaluate(()=>({offer:!document.querySelector('#player-next').hidden,paused:document.querySelector('#player-video').paused,chip:!document.querySelector('#player-resumed').hidden}));
 assert.deepEqual(afterSleep,{offer:false,paused:true,chip:false});assert.deepEqual(plays,['412']);await close();assert.equal(await p.evaluate(()=>window.__sleepPending()),false);
 // Fresh same-video resume after timer completion. Timer set and close without firing must retire it.
 stored={position:754,duration:1800};await open();await wait(()=>reads.length===2,'reopened resume');await reply(reads[1].req,{position:754,duration:1800});await wait(async()=>await p.evaluate(()=>window.__time===754),'fresh resume');
 await setTimer();await close();assert.equal(await p.evaluate(()=>window.__sleepPending()),false);assert.equal(await p.evaluate(()=>window.__fireSleep()),false);
 console.log(JSON.stringify({locale,afterSleep,plays,posts:posts.map(x=>x.position),errors}));assert.deepEqual(errors,[]);await p.close();
 }}finally{await b.close()}
})().catch(e=>{console.error(e);process.exit(1)});
