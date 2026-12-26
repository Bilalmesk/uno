const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
const URL0='http://127.0.0.1:8968/';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1280,height:900}});
 const peer='channel:901';
 const make=(id)=>({peer_key:peer,msg_id:id,sender_key:peer,ts:1700000000+id,text:'synthetic pin '+id,out:false});
 async function run(which){
  const page=await browser.newPage(), held=[], history=[],reads=[],errs=[];
  let capture=false;
  const wait=async (arr,n)=>{for(let i=0;i<100&&arr.length<n;i++)await pause(50);assert.equal(arr.length,n);};
  const pins=(req,ids,total=ids.length,complete=true)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify({ids,total,complete})});
  const rows=(req,ids,next)=>req.respond({status:200,contentType:'application/json',body:JSON.stringify({messages:ids.map(make),peers:{},read_inbox:900,next_before:next})});
  page.on('pageerror',e=>errs.push(e.message));
  await page.setRequestInterception(true);
  page.on('request',req=>{
   const u=new URL(req.url());
   if(u.pathname==='/api/pins'&&u.searchParams.get('peer')===peer){held.push(req);return;}
   if(which==='rapid'&&u.pathname==='/api/messages'&&u.searchParams.get('peer')===peer){
     if(u.searchParams.get('before')){history.push(req);return;}
     return rows(req,[900],900);
   }
   if(capture&&u.pathname.startsWith('/api/read')&&req.method()==='POST'){reads.push(JSON.parse(req.postData()||'{}'));return req.respond({status:200,contentType:'application/json',body:'{"ok":true}'});}
   return req.continue();
  });
  const snap=()=>page.evaluate(()=>{const b=document.querySelector('#pinned-bar');return {peer:state.active,latest:activePinnedMessage(),banner:b.dataset.id,count:b.dataset.count,label:document.querySelector('#pinned-label').textContent,preview:document.querySelector('#pinned-preview').textContent,hidden:b.hidden,next:!document.querySelector('#pinned-next').hidden,ids:pinList.ids,total:pinList.total,complete:pinList.complete,rows:state.messages.map(m=>m.msg_id),linked:[...document.querySelectorAll('.msg.linked')].map(x=>x.dataset.id)}});
  try{
   await page.goto(URL0+'#peer='+peer,{waitUntil:'domcontentloaded'});
   await wait(held,1);
   if(which==='held'){
    await page.waitForFunction(()=>state.active==='channel:901');
    await page.evaluate(()=>handleEvent('dialog_meta',{peer_key:'channel:901',pinned_message:950}));
    const pending=await snap(); assert.equal(pending.latest,950);assert.equal(pending.banner,'950');
    await pins(held[0],[900,700,400]);
    await page.waitForFunction(()=>pinList.ids.length===3);
    let after=await snap();
    console.log('HELD old list overwritten newer event',JSON.stringify(after));
    assert.equal(after.latest,950);assert.equal(after.banner,'900');assert.equal(held.length,1);
    return;
   }
   await pins(held[0],which==='partial'?[900,700]:[900,700,400],which==='partial'?7:3,which!=='partial');
   await page.waitForFunction(()=>pinList.ids.length>=2&&!state.pendingHistory);
   await pause(250);capture=true;
   const first=await snap();
   assert.equal(first.banner,'900');
   if(which==='loaded'){
    await page.evaluate(()=>handleEvent('dialog_meta',{peer_key:'channel:901',pinned_message:950}));
    let after=await snap();
    await page.click('#pinned-next'); await page.waitForFunction(()=>document.querySelector('#pinned-bar').dataset.id==='700');
    const step=await snap();
    console.log('LOADED event and stepped stale list',JSON.stringify({after,step,requests:held.length,reads}));
    assert.equal(after.latest,950);assert.equal(after.banner,'900');assert.equal(step.banner,'700');assert.equal(held.length,1);assert.deepEqual(reads,[]);
   }else if(which==='partial'){
    await page.click('#pinned-next');await page.waitForFunction(()=>document.querySelector('#pinned-bar').dataset.id==='700');
    const second=await snap();await page.click('#pinned-next');await page.waitForFunction(()=>document.querySelector('#pinned-bar').dataset.id==='900');
    const wrapped=await snap();
    console.log('PARTIAL wraps without incomplete disclosure',JSON.stringify({first,second,wrapped,reads}));
    assert.equal(second.total,7);assert.equal(second.complete,false);assert.equal(second.count,'2');assert.equal(second.label,'Pinned message #2');assert.equal(wrapped.banner,'900');assert.deepEqual(reads,[]);
   }else{
    await page.click('#pinned-next');await wait(history,1);
    await page.click('#pinned-next');await wait(history,2);
    await rows(history[1],[400,700],0);
    await page.waitForFunction(()=>document.querySelector('.msg[data-id="400"].linked'));
    const newer=await snap();
    await rows(history[0],[400,700],0);
    await page.waitForFunction(()=>document.querySelector('.msg[data-id="700"].linked'));
    const older=await snap();
    console.log('RAPID stale landing and repeated rows',JSON.stringify({newer,older,reads}));
    assert.equal(older.banner,'400');assert.ok(older.linked.includes('700'));assert.ok(older.rows.filter(x=>x===700).length>1);assert.deepEqual(reads,[]);
   }
   assert.deepEqual(errs,[]);
  }finally{await page.close();}
 }
 try {for(const x of ['loaded','held','partial','rapid']) await run(x);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
