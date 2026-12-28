const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = new URL(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1');
const busy = {status:503,contentType:'application/json',body:'{"error":"DUMMY-WAIT-CONTRAST"}'};
const cases = [
  ['en','telegram-light'], ['ar','telegram-dark'], ['ar','parchment'],
  ['en','uno-mint'], ['ar','cinema'],
];

function luminance(rgb) {
  return rgb.map(value => {
    const channel=value/255;
    return channel<=.04045 ? channel/12.92 : ((channel+.055)/1.055)**2.4;
  }).reduce((total,channel,i)=>total+channel*[.2126,.7152,.0722][i],0);
}

async function pixels(page, clip) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const png = await page.screenshot({clip,encoding:'base64',captureBeyondViewport:false});
  // Decode the actual screenshot in Chrome itself; no new npm dependency.
  return page.evaluate(async encoded=>{
    const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
    const ctx=canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0);
    bitmap.close();
    return [...ctx.getImageData(0,0,canvas.width,canvas.height).data];
  },png);
}

async function sample(page, selector, theme, surface) {
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),theme,'actual selected theme');
  const cdp=await page.createCDPSession();
  try {
    for (const [forced,scheme] of [[false,'light'],[true,'light'],[true,'dark']]) {
      await cdp.send('Emulation.setEmulatedMedia',{features:[
        {name:'forced-colors',value:forced?'active':'none'},
        {name:'prefers-color-scheme',value:scheme},
        {name:'prefers-reduced-motion',value:'reduce'},
      ]});
      await page.waitForSelector(selector,{visible:true});
      const state=await page.$eval(selector,el=>{
        const r=el.getBoundingClientRect(),s=getComputedStyle(el);
        return {clip:{x:Math.round(r.x+r.width/2)-2,y:Math.round(r.y+r.height/2)-2,width:4,height:4},
          size:[r.width,r.height], name:el.getAttribute('aria-label'),role:el.getAttribute('role'),
          animation:s.animationName,forced:matchMedia('(forced-colors: active)').matches};
      });
      assert.deepEqual(state.size,[96,10]);
      assert.equal(state.role,'status'); assert.ok(state.name);
      assert.equal(state.animation,'none'); assert.equal(state.forced,forced);
      const shown=await pixels(page,state.clip);
      let hidden;
      await page.$eval(selector,el=>el.style.visibility='hidden');
      try {hidden=await pixels(page,state.clip);}
      finally {await page.$eval(selector,el=>el.style.removeProperty('visibility'));}
      assert.equal(shown.length,hidden.length); assert.ok(shown.length>=64);
      const ratios=[];
      for(let i=0;i<shown.length;i+=4){
        const a=luminance(shown.slice(i,i+3)),b=luminance(hidden.slice(i,i+3));
        ratios.push((Math.max(a,b)+.05)/(Math.min(a,b)+.05));
      }
      ratios.sort((a,b)=>a-b);
      const ratio=ratios[Math.floor(ratios.length/2)];
      const label=theme+' '+surface+' '+(forced?'forced '+scheme:'normal');
      console.log(label+' measured contrast '+ratio.toFixed(2)+':1');
      assert.ok(ratio>=3,label+' waiting indicator must contrast with the actual backdrop');
    }
  } finally {
    await cdp.send('Emulation.setEmulatedMedia',{features:[]}); await cdp.detach();
  }
}

async function newPage(browser,lang,theme) {
  const context=await browser.createBrowserContext();
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  await page.setViewport({width:lang==='ar'?350:1100,height:lang==='ar'?520:700});
  await page.evaluateOnNewDocument((lang,theme)=>{
    localStorage.setItem('uno-lang',lang);
    localStorage.setItem('uno-theme',theme);
    localStorage.setItem('uno-theme-followed-default','1');
  },lang,theme);
  return {context,page};
}

async function listWait(browser,lang,theme) {
  const {context,page}=await newPage(browser,lang,theme);
  try {
    // Keep the list wide enough to show its own banner in both directions.
    await page.setViewport({width:1100,height:700});
    let sampling=true; const held=[];
    await page.setRequestInterception(true);
    page.on('request',req=>{
      if(new URL(req.url()).pathname!=='/api/sync')return req.continue();
      if(sampling){held.push(req);return;}
      return req.respond(busy);
    });
    const root=new URL(url); root.hash='';
    await page.goto(root.href,{waitUntil:'domcontentloaded'});
    // enterApp exposes the ready frame before its initial cached-dialog refresh
    // completes. Let that existing refresh finish before starting this explicit
    // sync; otherwise its late success can hide the held sync's banner.
    await page.waitForFunction(()=>state.status?.state==='ready'&&!document.querySelector('#app').hidden&&
      state.dialogs.length>0&&document.querySelector('#list-banner').hidden);
    await page.evaluate(()=>{void loadChats();});
    await page.waitForSelector('#list-banner-text .waiting-shape',{visible:true});
    const until=Date.now()+3000;
    while(!held.length&&Date.now()<until)await new Promise(r=>setTimeout(r,25));
    assert.ok(held.length,'sync request actually held');
    await sample(page,'#list-banner-text .waiting-shape',theme,'list');
    sampling=false;
    for(const req of held)await req.respond(busy);
    await page.waitForFunction(()=>!document.querySelector('#list-retry').hidden&&document.querySelector('#list-banner').classList.contains('error'));
    assert.equal(await page.$('#list-banner-text .waiting-shape'),null);
  } finally {await context.close();}
}

async function viewerWait(browser,lang,theme) {
  const {context,page}=await newPage(browser,lang,theme);
  try {
    const full=[];
    await page.setRequestInterception(true);
    page.on('request',req=>{
      const u=new URL(req.url());
      if(u.pathname==='/api/media-b64'&&u.searchParams.get('id')==='901'&&!u.searchParams.has('thumb')){
        full.push(req);return;
      }
      return req.continue();
    });
    const chat=new URL(url);chat.hash='peer=user:1';
    await page.goto(chat.href,{waitUntil:'networkidle2'});
    await page.waitForFunction(()=>state.active==='user:1'&&state.messages.length>0);
    await page.evaluate(()=>{
      state.messages=[{sender_key:'user:1',peer_key:'user:1',msg_id:901,ts:1700000901,
        text:'DUMMY photo',media_kind:'photo',media_json:'{"w":320,"h":200}',photo_revision:'photo-901'}];
      state.hasMore=false;state.pinBottom=true;renderMessages();
    });
    const thumb='.msg[data-id="901"] img[data-media]';
    await page.waitForFunction(sel=>document.querySelector(sel)?.naturalWidth>0,{},thumb);
    assert.equal(full.length,0,'thumbnail does not prefetch original');
    await page.click(thumb);
    await page.waitForSelector('#viewer-status .waiting-shape',{visible:true});
    const until=Date.now()+3000;
    while(!full.length&&Date.now()<until)await new Promise(r=>setTimeout(r,25));
    assert.equal(full.length,1,'one held original request');
    await sample(page,'#viewer-status .waiting-shape',theme,'viewer');
    await full[0].respond(busy);
    await page.waitForFunction(()=>document.querySelector('#viewer').dataset.state==='failed');
    assert.equal(await page.$('#viewer-status .waiting-shape'),null);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'viewer-close');
  } finally {await context.close();}
}

(async()=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});
  try {
    for(const [lang,theme] of cases){
      await listWait(browser,lang,theme);
      await viewerWait(browser,lang,theme);
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
