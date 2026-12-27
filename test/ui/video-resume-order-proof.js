const assert=require('node:assert/strict'), puppeteer=require('puppeteer-core');
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'],headless:'new',defaultViewport:{width:1100,height:760}});
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async(fn,label)=>{for(let i=0;i<200;i++){if(await fn())return;await sleep(25)}throw Error('timeout '+label)};
 const errors=[], findings=[];
 try {for(const locale of ['en','ar']){
 const page=await browser.newPage();await page.evaluateOnNewDocument(l=>localStorage.setItem('uno-lang',l),locale);
 page.on('pageerror',e=>errors.push(String(e)));
 let reads=[],writes=[],stored={position:754,duration:1800}, holdReads=true,holdPositive=false;
 const response=(req,body)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
 const commit=entry=>{stored=entry.body.position>=3&&entry.body.position<1790?{position:entry.body.position,duration:1800}:null;return response(entry.req,{saved:true})};
 await page.setRequestInterception(true);
 page.on('request',req=>{if(new URL(req.url()).pathname!='/api/playback')return req.continue();
 if(req.method()==='GET'){const entry={req,snapshot:stored||{position:0,duration:0}};reads.push(entry);if(!holdReads)return response(req,entry.snapshot);return}
 const entry={req,body:JSON.parse(req.postData())};writes.push(entry);
 if(holdPositive&&entry.body.position>=3&&entry.body.position<1790){entry.held=true;return}
 return commit(entry);
 });
 await page.goto('http://127.0.0.1:8907/#peer=user:1',{waitUntil:'networkidle2'});
 const open=async()=>{await page.click('.msg[data-id="412"] .play.video');await page.waitForFunction(()=>document.querySelector('#player-video').readyState>=2&&document.querySelector('#player').open);
 await page.evaluate(()=>{const v=document.querySelector('#player-video');v.pause();window.__fakeTime=0;Object.defineProperty(v,'duration',{configurable:true,get:()=>1800});Object.defineProperty(v,'currentTime',{configurable:true,get:()=>window.__fakeTime,set:x=>{window.__fakeTime=Number(x)||0}});document.querySelector('#player-stage').focus()});await sleep(200)};
 const clock=()=>page.evaluate(()=>window.__fakeTime);
 const chip=()=>page.evaluate(()=>!document.querySelector('#player-resumed').hidden);
 const close=async()=>{await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('#player').open);await sleep(200)};
 await open();await wait(()=>reads.length===1,'first held GET');
 await page.keyboard.press('ArrowRight');assert.equal(await clock(),5);
 await response(reads[0].req,{position:754,duration:1800});await sleep(250);
 findings.push({locale,case:'held GET after trusted ArrowRight',expected:5,actual:await clock(),chip:await chip()});
 await close();
 // Ordinary early close while resume lookup still held; existing record must survive.
 stored={position:754,duration:1800};await open();await wait(()=>reads.length===2,'early close GET');
 await close();
 findings.push({locale,case:'early close with pending lookup',expected:754,actual:stored?.position||0,saves:writes.slice(-3).map(x=>x.body.position)});
 await response(reads[1].req,reads[1].snapshot);await sleep(200);
 // Close with GET outstanding; same-message reopening must ignore old intent.
 stored={position:754,duration:1800};await open();await wait(()=>reads.length===3,'second GET');await close();
 await open();await wait(()=>reads.length===4,'third GET');
 await response(reads[2].req,{position:600,duration:1800});await sleep(200);
 assert.equal(await clock(),0,'retired prior player intent ignored');
 const beforeRetiredPause=writes.length;
 await page.evaluate(()=>document.querySelector('#player-video').dispatchEvent(new Event('pause')));await sleep(250);
 findings.push({locale,case:'retired lookup response while new lookup pending',expected:0,actual:writes.length-beforeRetiredPause});
 await response(reads[3].req,{position:754,duration:1800});await wait(async()=>await clock()===754,'resume current intent');assert.equal(await chip(),true);
 // Hold an ordinary positive save from current session, then explicit trusted restart.
 holdPositive=true;const initial=writes.length;
 await page.evaluate(()=>document.querySelector('#player-video').dispatchEvent(new Event('pause')));
 await wait(()=>writes.slice(initial).some(x=>x.held),'held positive save');
 const pending=writes.slice(initial).filter(x=>x.held);
 await page.click('#player-start-over');assert.equal(await clock(),0);assert.equal(await chip(),false);
 await sleep(250);
 const prematureClear=writes.slice(initial).some(x=>x.body.position===0);
 assert.equal(prematureClear,false,'clear is not admitted before older in-flight save');
 holdPositive=false;for(const entry of pending)await commit(entry);
 await wait(()=>writes.slice(initial).some(x=>x.body.position===0),'zero save after prior completes');
 await wait(()=>stored===null,'clear committed after prior save');
 await sleep(250);
 findings.push({locale,case:'reverse synthetic persistence completion after Start over',expected:null,actual:stored,held:pending.map(x=>x.body.position)});
 // End event clears where currently watched; close shouldn't restore a near-end position.
 await page.evaluate(()=>{window.__fakeTime=1799;document.querySelector('#player-video').dispatchEvent(new Event('ended'))});
 await wait(()=>stored===null,'end clear');await close();assert.equal(stored,null);
 holdReads=false;await open();await sleep(200);assert.equal(await clock(),0);assert.equal(await chip(),false);await close();
 holdReads=true;stored={position:754,duration:1800};const priorReads=reads.length;await open();await wait(()=>reads.length===priorReads+1,'end held GET');
 await page.evaluate(()=>{window.__fakeTime=1799;document.querySelector('#player-video').dispatchEvent(new Event('ended'))});await wait(()=>stored===null,'ended clear while lookup pending');
 await response(reads[priorReads].req,{position:754,duration:1800});await sleep(250);
 findings.push({locale,case:'ended while lookup pending',expected:1799,actual:await clock(),chip:await chip()});
 await close();await page.close();
 }}finally{await browser.close()}
 console.log(JSON.stringify({findings,errors},null,2));assert.deepEqual(errors,[]);assert.equal(findings.length,10);assert.equal(findings.filter(x=>x.case.startsWith('retired lookup')&&x.actual!==0).length,0,'retired lookup does not open newer save gate');assert.equal(findings.filter(x=>x.case.startsWith('ended while')&&(x.actual!==1799||x.chip)).length,0,'ended player cannot be rewound by lookup');
 assert.equal(findings.filter(x=>x.case.startsWith('held GET')&&x.actual!==x.expected).length,0,'late GET respects deliberate seek');
 assert.equal(findings.filter(x=>x.case.startsWith('early close')&&x.actual!==754).length,0,'early close retains saved position');
 assert.equal(findings.filter(x=>x.case.startsWith('reverse')&&x.actual!==null).length,0,'ordered writes keep clear');
})().catch(e=>{console.error(e);process.exit(1)});
