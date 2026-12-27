const assert=require('node:assert/strict');const puppeteer=require('puppeteer-core');
async function axStatus(page,selector) {
 const session=await page.createCDPSession();
 try { const {root}=await session.send('DOM.getDocument'); const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector}); const {nodes}=await session.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:true});return nodes.slice(0,5).map(n=>({role:n.role?.value,name:n.name?.value,ignored:n.ignored})); } finally {await session.detach();}
}
async function statusState(page,selector) {
 const dom=await page.$eval(selector,el=>({label:el.getAttribute('aria-label'),role:el.getAttribute('role'),childLabel:el.querySelector('.waiting-shape')?.getAttribute('aria-label'),text:el.textContent.trim(),shape:!!el.querySelector('.waiting-shape'),anim:el.querySelector('.waiting-shape')?getComputedStyle(el.querySelector('.waiting-shape')).animationName:null,visible:el.getClientRects().length>0}));return {dom,ax:await axStatus(page,dom.shape?selector+' .waiting-shape':selector)};
}


(async()=>{const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});try{
for(const lang of ['en','ar']){
const page=await browser.newPage();page.setDefaultTimeout(18000);await page.setViewport({width:1100,height:700});if(lang==='ar')await page.evaluateOnNewDocument(()=>localStorage.setItem('uno-lang','ar'));
let held=null, count=0;await page.setRequestInterception(true);page.on('request',req=>{if(new URL(req.url()).pathname==='/api/sync'){count++;if(count===1){held=req;return;}return req.respond({status:503,contentType:'application/json',body:'{"error":"DUMMY-SYNC-FAIL"}'});}return req.continue();});
await page.goto('http://127.0.0.1:8907/',{waitUntil:'domcontentloaded'});
await page.waitForFunction(()=>state.status?.state==='ready' && !document.querySelector('#app').hidden);
await page.evaluate(()=>{void loadChats()});
await page.waitForFunction(()=>!document.querySelector('#list-banner').hidden&&document.querySelector('#list-banner-text .waiting-shape'));
while(!held)await new Promise(r=>setTimeout(r,30));const wait=await statusState(page,'#list-banner-text');console.log('LIST-WAIT',lang,JSON.stringify(wait));assert.ok(wait.dom.childLabel);
await held.respond({status:503,contentType:'application/json',body:'{"error":"DUMMY-SYNC-FAIL"}'});
await page.waitForFunction(()=>!document.querySelector('#list-retry').hidden&&document.querySelector('#list-banner').classList.contains('error'));let res=await statusState(page,'#list-banner-text');
console.log('LIST-FAIL',lang,'attempts',count,JSON.stringify(res),'retry',await page.$eval('#list-retry',e=>({text:e.textContent,hidden:e.hidden})));
assert.equal(count,3);assert.ok(!res.dom.shape&&res.dom.text.includes('DUMMY-SYNC-FAIL')&&!res.dom.label);await page.close();
}
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});