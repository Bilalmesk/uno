const assert=require('node:assert/strict');
const puppeteer=require('puppeteer-core');
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1280,height:900}});
 const page=await browser.newPage();let held,release,asks=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.setRequestInterception(true);
 page.on('request',req=>{
  const u=new URL(req.url());
  if(u.pathname==='/api/discussion'){
    asks.push([u.searchParams.get('peer'),u.searchParams.get('id')]);
    const reply=()=>req.respond({status:200,contentType:'application/json',body:JSON.stringify({peer:'channel:904',id:7001})});
    if(held) {release=reply;return;}
    return reply();
  }return req.continue();
 });
 const url='http://127.0.0.1:8967/';
 const openSource=async()=>{await page.goto(url+'#peer=channel:901',{waitUntil:'domcontentloaded'});await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>state.active==='channel:901'&&!!document.querySelector('#messages .msg[data-id="470"] .msg-comments'),{timeout:20000});};
 const click=()=>page.click('#messages .msg[data-id="470"] .msg-comments');
 try{
  await openSource();await click();await page.waitForFunction(()=>state.active==='channel:904',{timeout:10000});
  assert.deepEqual(asks,[['channel:901','470']]);console.log('POSITIVE trusted current discussion opens exact copy');
  held=true;await openSource();await click();
  for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,30));
  assert.ok(release,'held exact discussion request');assert.deepEqual(asks,[['channel:901','470'],['channel:901','470']]);
  const other=await page.evaluate(()=>[...document.querySelectorAll('#chatlist [data-peer]')].map(x=>x.dataset.peer).find(x=>x&&x!=='channel:901'&&x!=='channel:904'));
  assert.ok(other,'other fixture chat');
  await page.click('#chatlist [data-peer="'+other+'"]');await page.waitForFunction(k=>state.active===k,{timeout:10000},other);
  await release();await new Promise(r=>setTimeout(r,800));
  const actual=await page.evaluate(()=>state.active);
  console.log('LATE expected '+other+' actual '+actual);
  assert.equal(actual,other,'held discussion reply must not navigate after chat switch');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
