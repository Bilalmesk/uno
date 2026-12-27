const {PNG}=require('pngjs');const assert=require('node:assert/strict');const puppeteer=require('puppeteer-core');

async function sampleWaitContrast(page, selector, lang, theme, surface) {
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),theme,'theme must be active');
 const session=await page.createCDPSession();
 try {
 for(const [forced,scheme] of [[false,'light'],[true,'light'],[true,'dark']]) {
  await session.send('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:forced?'active':'none'},{name:'prefers-color-scheme',value:scheme},{name:'prefers-reduced-motion',value:'reduce'}]});
  const rect=await page.$eval(selector,e=>{const r=e.getBoundingClientRect();const s=getComputedStyle(e);return {x:Math.round(r.x+r.width/2)-2,y:Math.round(r.y+r.height/2)-2,width:4,height:4,fill:s.backgroundColor,anim:s.animationName,forced:matchMedia('(forced-colors: active)').matches,role:e.getAttribute('role'),name:e.getAttribute('aria-label'),size:[r.width,r.height]};});
  assert.equal(rect.forced,forced);assert.equal(rect.anim,'none');assert.ok(rect.name);assert.deepEqual(rect.size,[96,10]);
  const clip={x:rect.x,y:rect.y,width:4,height:4};
  const snap=async()=>{await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));return require('pngjs').PNG.sync.read(Buffer.from(await page.screenshot({clip,captureBeyondViewport:false}))).data};
  const shown=await snap();await page.$eval(selector,e=>e.style.visibility='hidden');const hidden=await snap();await page.$eval(selector,e=>e.style.removeProperty('visibility'));
  const lum=c=>c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((v,x,i)=>v+x*[.2126,.7152,.0722][i],0);
  const ratios=[];for(let i=0;i<shown.length;i+=4){const a=lum([...shown.slice(i,i+3)]),b=lum([...hidden.slice(i,i+3)]);ratios.push((Math.max(a,b)+.05)/(Math.min(a,b)+.05))}
  ratios.sort((a,b)=>a-b);
  console.log('WAIT-CONTRAST '+JSON.stringify({lang,theme,surface,forced,scheme,rect,foreground:[...shown.slice(0,3)],background:[...hidden.slice(0,3)],median:ratios[8],min:ratios[0],max:ratios[15]})); assert.ok(ratios[8]>=3,'sole graphic is below 3:1: '+theme+' '+surface+' '+forced+' '+scheme);
 }
 } finally {await session.send('Emulation.setEmulatedMedia',{features:[]});await session.detach();}
}

async function axStatus(page,selector) {
 const session=await page.createCDPSession();
 try { const {root}=await session.send('DOM.getDocument'); const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector}); const {nodes}=await session.send('Accessibility.getPartialAXTree',{nodeId,fetchRelatives:true});return nodes.slice(0,5).map(n=>({role:n.role?.value,name:n.name?.value,ignored:n.ignored})); } finally {await session.detach();}
}
async function statusState(page,selector) {
 const dom=await page.$eval(selector,el=>({label:el.getAttribute('aria-label'),role:el.getAttribute('role'),childLabel:el.querySelector('.waiting-shape')?.getAttribute('aria-label'),text:el.textContent.trim(),shape:!!el.querySelector('.waiting-shape'),anim:el.querySelector('.waiting-shape')?getComputedStyle(el.querySelector('.waiting-shape')).animationName:null,visible:el.getClientRects().length>0}));return {dom,ax:await axStatus(page,dom.shape?selector+' .waiting-shape':selector)};
}


(async()=>{const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});try{
for(const [lang,theme] of [["en","telegram-light"],["ar","telegram-dark"],["en","uno"],["ar","parchment"],["en","graphite"],["ar","tideline"],["en","fern"],["ar","oled"],["en","warm-light"],["ar","uno-mint"],["en","cinema"]]){
const page=await browser.newPage();page.setDefaultTimeout(18000);await page.setViewport({width:1100,height:700});await page.evaluateOnNewDocument((lang,theme)=>{localStorage.setItem('uno-lang',lang);localStorage.setItem('uno-theme',theme);localStorage.setItem('uno-theme-followed-default','1')},lang,theme);
let held=null, count=0, sampling=true;const pending=[];await page.setRequestInterception(true);page.on('request',req=>{if(new URL(req.url()).pathname==='/api/sync'){count++;if(sampling){if(!held)held=req;pending.push(req);return;}return req.respond({status:503,contentType:'application/json',body:'{"error":"DUMMY-SYNC-FAIL"}'});}return req.continue();});
await page.goto('http://127.0.0.1:8907/',{waitUntil:'domcontentloaded'});
await page.waitForFunction(()=>state.status?.state==='ready' && !document.querySelector('#app').hidden);
await page.evaluate(()=>{void loadChats()});
await page.waitForFunction(()=>!document.querySelector('#list-banner').hidden&&document.querySelector('#list-banner-text .waiting-shape'));
while(!held)await new Promise(r=>setTimeout(r,30));const wait=await statusState(page,'#list-banner-text');console.log('LIST-WAIT',lang,JSON.stringify(wait));assert.ok(wait.dom.childLabel);assert.equal(wait.dom.anim,'none');const target='#list-banner-text .waiting-shape';const rect=await page.$eval(target,e=>{const r=e.getBoundingClientRect();return{x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height),theme:document.documentElement.dataset.theme,background:getComputedStyle(e).backgroundColor}});const clip={x:rect.x,y:rect.y,width:rect.width,height:rect.height};const shown=PNG.sync.read(Buffer.from(await page.screenshot({clip,captureBeyondViewport:false})));await page.$eval(target,e=>e.style.visibility='hidden');const hidden=PNG.sync.read(Buffer.from(await page.screenshot({clip,captureBeyondViewport:false})));await page.$eval(target,e=>e.style.removeProperty('visibility'));let max=0,pixelCount=0,sum=0;for(let i=0;i<shown.data.length;i+=4){const d=Math.max(...[0,1,2].map(k=>Math.abs(shown.data[i+k]-hidden.data[i+k])));max=Math.max(max,d);if(d)pixelCount++;sum+=d;}console.log('LIST-PIXELS',lang,JSON.stringify({rect,max,pixelCount,pixels:shown.data.length/4,mean:sum/(shown.data.length/4)}));
await sampleWaitContrast(page,target,lang,theme,'list');
sampling=false; for(const req of pending) await req.respond({status:503,contentType:'application/json',body:'{"error":"DUMMY-SYNC-FAIL"}'});
await page.waitForFunction(()=>!document.querySelector('#list-retry').hidden&&document.querySelector('#list-banner').classList.contains('error'));let res=await statusState(page,'#list-banner-text');
console.log('LIST-FAIL',lang,'attempts',count,JSON.stringify(res),'retry',await page.$eval('#list-retry',e=>({text:e.textContent,hidden:e.hidden})));
assert.equal(count,3);assert.ok(!res.dom.shape&&res.dom.text.includes('DUMMY-SYNC-FAIL')&&!res.dom.label);await page.close();
}
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1)});