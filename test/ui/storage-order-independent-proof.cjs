const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = {photos:false,files:true,videos:true,voice:true,limit_mb:11};
const B = {photos:true,files:false,videos:false,voice:true,limit_mb:29};
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try {
  async function fixture() {
   const p=await browser.newPage();await p.setViewport({width:1200,height:900});
   const gets=[],posts=[];
   await p.setRequestInterception(true);
   p.on('request',req=>{
    if(new URL(req.url()).pathname!=='/api/auto-download'){void req.continue();return;}
    if(req.method()==='GET')gets.push(req);else if(req.method()==='POST')posts.push({req,body:JSON.parse(req.postData())});else void req.continue();
   });
   await p.goto('http://127.0.0.1:8902/#peer=user:1',{waitUntil:'networkidle2'});
   const click=async sel=>p.$eval(sel,n=>n.click());
   const wait=async (a,n)=>{for(let i=0;i<100&&a.length<n;i++)await sleep(30);assert.ok(a.length>=n,'request '+n+' not observed');};
   const response=async(req,body,status=200)=>req.respond({status,contentType:'application/json',body:JSON.stringify(body)});
   const show=()=>p.evaluate(()=>{let e=id=>document.querySelector('#auto-download-'+id);return {videos:e('videos').checked,voice:e('voice').checked,limit:e('limit').value,disabled:[e('videos').disabled,e('voice').disabled,e('limit').disabled],status:e('status').textContent,visible:!document.querySelector('#settings-panel-storage').hidden}});
   const open=async()=>{await click('#btn-settings');await p.waitForSelector('#settings',{visible:true});await click('#settings-tab-storage');await p.waitForSelector('#auto-download-videos',{visible:true});};
   const revisit=async()=>{await click('#settings-tab-appearance');await click('#settings-tab-storage');};
   const holdGet=async(n,body,status=200)=>{await wait(gets,n);await response(gets[n-1],body,status);await sleep(180);};
   const saveReply=async(n,body)=>{await wait(posts,n);await response(posts[n-1].req,body);await sleep(180);};
   return {p,gets,posts,click,wait,response,show,open,revisit,holdGet,saveReply};
  }
  {
   let f=await fixture();await f.open();await f.wait(f.gets,1);await f.revisit();await f.holdGet(2,B);await f.holdGet(1,A);
   const after=await f.show();console.log('CONTROL reversed GET',JSON.stringify(after));assert.equal(after.limit,'29');assert.equal(after.videos,false);assert.equal(f.posts.length,0);await f.p.close();
  }
  {
   let f=await fixture();await f.open();await f.holdGet(1,A);await f.revisit();await f.wait(f.gets,2);
   const during=await f.show();await f.click('#auto-download-voice');await f.wait(f.posts,1);
   const old=f.posts[0].body;await f.holdGet(2,B);const fresh=await f.show();await f.saveReply(1,old);const after=await f.show();
   console.log('OBSERVED pending GET retained old handler and late POST repaints',JSON.stringify({during,old,fresh,after}));
   assert.deepEqual(during.disabled,[false,false,false]);assert.equal(old.limit_mb,11);assert.equal(old.photos,false);assert.equal(old.files,true);assert.equal(fresh.limit,'29');assert.equal(after.limit,'11');assert.equal(after.voice,false);
   await f.p.close();
  }
  {
   let f=await fixture();await f.open();await f.holdGet(1,{error:'fixture unavailable'},502);const failed=await f.show();
   await f.p.click('#auto-download-limit');await f.p.type('#auto-download-limit','17');await f.p.click('#auto-download-title');await f.wait(f.posts,1);
   const invented=f.posts[0].body;await f.saveReply(1,invented);console.log('OBSERVED failed GET allowed invented defaults save',JSON.stringify({failed,invented,after:await f.show()}));
   assert.deepEqual(failed.disabled,[false,false,false]);assert.equal(invented.photos,true);assert.equal(invented.files,false);assert.equal(invented.limit_mb,17);await f.p.close();
  }
  {
   let f=await fixture();await f.open();await f.holdGet(1,A);
   await f.click('#auto-download-videos');await f.wait(f.posts,1);await f.click('#auto-download-voice');await f.wait(f.posts,2);
   const one=f.posts[0].body,two=f.posts[1].body;await f.saveReply(2,two);const latest=await f.show();await f.saveReply(1,one);const after=await f.show();
   console.log('OBSERVED reversed saves rollback latest toggle',JSON.stringify({one,two,latest,after}));
   assert.equal(latest.voice,false);assert.equal(after.voice,true);await f.p.close();
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
