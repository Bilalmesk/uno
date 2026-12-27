const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const A={photos:false,files:true,videos:true,voice:true,limit_mb:11};
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
 for(const lang of ['en','ar']){
  const p=await browser.newPage();await p.setViewport({width:1200,height:900});
  await p.evaluateOnNewDocument(lang=>localStorage.setItem('uno-lang',lang),lang);
  await p.goto('http://127.0.0.1:8902/#peer=user:1',{waitUntil:'networkidle2'});
  const posts=[];p.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/auto-download')posts.push(JSON.parse(r.postData()))});
  const post=(route,body)=>p.evaluate(async({route,body})=>await (await fetch(route,{method:'POST',body:JSON.stringify(body)})).json(),{route,body});
  const debug=body=>post('/api/debug/auto-download',body);
  const read=()=>p.evaluate(async()=>await (await fetch('/api/auto-download')).json());
  const click=sel=>p.$eval(sel,n=>n.click());
  const open=async()=>{await click('#btn-settings');await p.waitForSelector('#settings',{visible:true});await click('#settings-tab-storage');await p.waitForSelector('#auto-download-videos',{visible:true})};
  const revisit=async()=>{await click('#settings-tab-appearance');await click('#settings-tab-storage')};
  const ready=()=>p.waitForFunction(()=>!document.querySelector('#auto-download-videos').disabled);
  const waitPosts=async n=>{for(let i=0;i<100&&posts.length<n;i++)await sleep(20);assert.ok(posts.length>=n,'expected '+n+' writes')};
  const ui=()=>p.evaluate(()=>{let e=id=>document.querySelector('#auto-download-'+id);return {videos:e('videos').checked,voice:e('voice').checked,limit:e('limit').value,status:e('status').textContent,disabled:[e('videos').disabled,e('voice').disabled,e('limit').disabled]}});
  await debug({hold_get_ms:0,fail_get:false,post_delays:[]});await post('/api/auto-download',A);posts.length=0;
  await open();await ready();await debug({post_delays:[1500,50,50]});
  await click('#auto-download-voice');await waitPosts(1);
  await p.$eval('#auto-download-limit',n=>{n.value='37';n.dispatchEvent(new Event('change',{bubbles:true}))});
  await revisit();await sleep(200);const held=await ui();await click('#auto-download-videos');
  if(!held.disabled.every(Boolean)) {console.log(lang,'REGRESSION reopened while previous commit held',JSON.stringify({held,posts}));throw Error('cross-visit predecessor not awaited')}
  assert.equal(posts.length,1);
  await ready();assert.equal(posts.length,2);let reopened=await ui();assert.equal(reopened.voice,false);assert.equal(reopened.limit,'37');
  await click('#auto-download-videos');await waitPosts(3);await sleep(250);const settled=await read();await revisit();await ready();const reread=await ui();
  assert.deepEqual(settled,{...A,videos:false,voice:false,limit_mb:37});assert.equal(reread.videos,false);assert.equal(reread.voice,false);assert.equal(reread.limit,'37');
  console.log(lang,'PASS delayed commit queued choice latest reread',JSON.stringify({held,reopened,posts,settled,reread}));
  await p.setRequestInterception(true);
  let mode='malformed-get';
  const misses=[];
  p.on('request',r=>{
    if(new URL(r.url()).pathname!=='/api/auto-download'){void r.continue();return}
    if(mode==='malformed-get'&&r.method()==='GET'){misses.push('GET');void r.respond({status:200,contentType:'application/json',body:JSON.stringify({videos:true,voice:true,limit_mb:25})});return}
    if(mode==='malformed-post'&&r.method()==='POST'){misses.push('POST');void r.respond({status:200,contentType:'application/json',body:JSON.stringify({videos:true,voice:true,limit_mb:25})});return}
    void r.continue();
  });
  posts.length=0;await revisit();await sleep(300);let badGET=await ui();await click('#auto-download-videos');await sleep(100);assert.ok(badGET.disabled.every(Boolean));assert.equal(posts.length,0);assert.ok(badGET.status);
  mode='normal';await revisit();await ready();mode='malformed-post';await click('#auto-download-videos');await waitPosts(1);await sleep(250);let badPOST=await ui();assert.notEqual(badPOST.status,lang==='ar'?'تم الحفظ':'Saved');assert.ok(badPOST.status);assert.equal(badPOST.limit,'37');
  mode='normal';assert.deepEqual(await read(),settled);await revisit();await ready();assert.equal((await ui()).videos,false);
  console.log(lang,'PASS incomplete success responses rejected',JSON.stringify({badGET,badPOST,misses}));
  await p.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
