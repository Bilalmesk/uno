const assert=require('node:assert/strict'),puppeteer=require('puppeteer-core');
(async()=>{const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'],headless:'new',defaultViewport:{width:1100,height:760}});
 const delay=ms=>new Promise(r=>setTimeout(r,ms));const wait=async(f)=>{for(let i=0;i<300;i++){if(await f())return;await delay(25)}throw Error('timeout')};
 try{for(const locale of ['en','ar']){
 const p=await b.newPage();await p.evaluateOnNewDocument(l=>localStorage.setItem('uno-lang',l),locale);const pending=[],plays=[],errors=[];
 p.on('pageerror',e=>errors.push(String(e)));await p.setRequestInterception(true);
 const reply=(req,body)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
 p.on('request',req=>{const url=new URL(req.url());if(url.pathname==='/api/playback/next'){pending.push(req);return}if(url.pathname==='/api/playback')return reply(req,{position:0,duration:0,saved:true});if(url.pathname==='/api/play')plays.push(url.searchParams.get('id'));return req.continue()});
 await p.goto('http://127.0.0.1:8907/#peer=user:1',{waitUntil:'networkidle2'});await p.click('.msg[data-id="412"] .play.video');
 await p.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);
 await p.evaluate(()=>{const v=document.querySelector('#player-video');v.pause();v.addEventListener('play',()=>v.pause());window.__time=1800;Object.defineProperty(v,'duration',{configurable:true,get:()=>1800});Object.defineProperty(v,'currentTime',{configurable:true,get:()=>window.__time,set:x=>{window.__time=Number(x)||0}});v.dispatchEvent(new Event('ended'));document.querySelector('#player-stage').focus()});
 await wait(()=>pending.length===1);await p.keyboard.press('ArrowLeft');assert.equal(await p.evaluate(()=>window.__time),1795);
 await reply(pending[0],{next:{id:413,episode:2,season:1,quality:'1080p',title:'Dummy',series:'Dummy'}});
 await delay(300);const shown=await p.evaluate(()=>!document.querySelector('#player-next').hidden);
 await delay(5400);
 console.log(JSON.stringify({locale,seek:1795,offerShown:shown,plays,errors}));
 assert.equal(shown,true,'current delayed offer paints after trusted seek');
 assert.ok(plays.includes('413'),'current adverse behavior auto-starts next despite seek');
 assert.deepEqual(errors,[]);await p.close();
 }}finally{await b.close()}
})().catch(e=>{console.error(e);process.exit(1)});
