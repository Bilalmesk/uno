const assert=require('node:assert/strict'), puppeteer=require('puppeteer-core');
(async()=>{
 const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});
 try{
  const context=await browser.createBrowserContext(),page=await context.newPage();
  await page.setViewport({width:1100,height:700});
  await page.evaluateOnNewDocument(()=>{localStorage.setItem('uno-lang','en');localStorage.setItem('uno-theme','uno-mint');localStorage.setItem('uno-theme-followed-default','1');});
  const dialogs=[],sync=[];
  await page.setRequestInterception(true);
  page.on('request',r=>{const p=new URL(r.url()).pathname;if(p==='/api/dialogs'&&!dialogs.length){dialogs.push(r);return;}if(p==='/api/sync'){sync.push(r);return;}return r.continue();});
  await page.goto('http://127.0.0.1:8907/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>state.status?.state==='ready'&&!document.querySelector('#app').hidden);
  const deadline=Date.now()+5000;
  while(!dialogs.length&&Date.now()<deadline) await new Promise(r=>setTimeout(r,20));
  assert.equal(dialogs.length,1,'startup dialogs held');
  await page.evaluate(()=>{void loadChats();});
  await page.waitForSelector('#list-banner-text .waiting-shape',{visible:true});
  while(!sync.length&&Date.now()<deadline) await new Promise(r=>setTimeout(r,20));
  assert.equal(sync.length,1,'one sync held');
  const read=()=>page.evaluate(()=>({hidden:document.querySelector('#list-banner').hidden,waiting:!!document.querySelector('#list-banner-text .waiting-shape'),dialogs:state.dialogs.length}));
  const before=await read();assert.deepEqual(before,{hidden:false,waiting:true,dialogs:0});
  console.log('CONTROL before late dialog release',JSON.stringify(before),'sync pending',sync.length);
  await dialogs[0].continue();
  await page.waitForFunction(()=>state.dialogs.length>0&&document.querySelector('#list-banner').hidden);
  const after=await read();assert.equal(after.hidden,true);assert.equal(after.waiting,true);assert.ok(after.dialogs>0);assert.equal(sync.length,1);
  console.log('CONTROL after late dialog release',JSON.stringify(after),'sync still pending',sync.length);
  await context.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
