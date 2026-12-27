const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const A={photos:false,files:true,videos:true,voice:true,limit_mb:11};
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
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
  await open();await ready();
  await debug({hold_get_ms:900,fail_get:false});
  await revisit();await sleep(100);let loading=await ui();await click('#auto-download-videos');await sleep(100);assert.deepEqual(loading.disabled,[true,true,true]);assert.equal(posts.length,0);await ready();
  await debug({hold_get_ms:0,fail_get:true});await revisit();await sleep(300);let failed=await ui();await click('#auto-download-voice');await sleep(100);assert.deepEqual(failed.disabled,[true,true,true]);assert.equal(posts.length,0);assert.ok(failed.status);
  await debug({fail_get:false,post_delays:[900,50]});await revisit();await ready();await click('#auto-download-videos');await waitPosts(1);await click('#auto-download-voice');await sleep(150);assert.equal(posts.length,1);assert.equal((await ui()).voice,false);await waitPosts(2);await sleep(250);let settled=await read();assert.deepEqual(settled,{...A,videos:false,voice:false});assert.equal((await ui()).voice,false);console.log(lang,'PASS load/failure/in-visit serial',JSON.stringify({loading,failed,posts,settled}));
  // The fixture commits the POST after its configured delay, not just its response.
  // Use different delays across visits; the latest explicit choice must survive.
  await debug({post_delays:[]});await post('/api/auto-download',A);await revisit();await ready();posts.length=0;
  await debug({post_delays:[2300,50]});await click('#auto-download-voice');await waitPosts(1);
  await revisit();await ready();let reopened=await ui();await click('#auto-download-videos');await waitPosts(2);
  await sleep(200);let latest=await read(),latestUI=await ui();
  await sleep(2400);let after=await read(),afterUI=await ui();await revisit();await ready();let reread=await ui();
  console.log(lang,'OBSERVED cross-visit overlap',JSON.stringify({posts,reopened,latest,latestUI,after,afterUI,reread}));
  assert.equal(posts.length,2);assert.equal(posts[0].voice,false);assert.equal(posts[1].videos,false);assert.equal(latest.videos,false);assert.equal(after.videos,true);assert.equal(afterUI.videos,false);assert.equal(reread.videos,true);
  assert.equal(after.photos,false);assert.equal(after.files,true);await p.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
