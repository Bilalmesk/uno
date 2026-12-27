const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8960/';
const baseline = process.argv.includes('--expect-baseline');
const other = 'uno-profile:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:';
const localKeys = ['uno-theme','uno-wide-messages','uno-sidebar-width','uno-streamer-mode',other+'uno-wide-messages',other+'uno-theme',other+'uno-sidebar-width'];
const expected = ['cinema','1','compact','1','1','telegram-light','expanded'];
const settle = page => page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const inspectReset = page => page.$eval('#reset-settings', el=>({
  inAppearance: !!el.closest('#settings-panel-appearance'),
  inProxy: !!el.closest('#proxy-fields'),
  inRepair: !!el.closest('#proxy-repair'),
  disabled: el.disabled,
  rendered: !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible',
}));

async function run(browser,lang,mode,width) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const writes = [];
  let watch = false;
  page.on('pageerror', e=>errors.push(e.message));
  page.on('request', req=>{
    const path = new URL(req.url()).pathname;
    if(watch && path.startsWith('/api/') && req.method() !== 'GET') writes.push(path);
  });
  try {
    await page.setViewport({width,height:720});
    await page.evaluateOnNewDocument((lang,keys,values)=>{
      localStorage.setItem('uno-lang',lang);
      if(sessionStorage.resetFixtureInitialized) return;
      sessionStorage.resetFixtureInitialized='1';
      keys.forEach((key,i)=>localStorage.setItem(key,values[i]));
      localStorage.setItem('uno-theme-followed-default','1');
    },lang,localKeys,expected);
    await page.setRequestInterception(true);
    page.on('request',req=>{
      const u=new URL(req.url());
      if(u.origin!==new URL(url).origin)return req.abort();
      if(u.pathname==='/api/proxy' && req.method()==='GET') {
        const body=mode==='refused'?{error:'fixture unavailable'}:{};
        return req.respond({status:mode==='refused'?503:200,contentType:'application/json',body:JSON.stringify(body)});
      }
      return req.continue();
    });
    await page.goto(url,{waitUntil:'networkidle2'});
    await page.waitForSelector('#chatlist [data-peer]',{visible:true});
    const keys = () => page.evaluate(keys=>keys.map(k=>localStorage.getItem(k)),localKeys);
    const chats = () => page.$$eval('#chatlist [data-peer]',nodes=>nodes.map(x=>[x.dataset.peer,x.querySelector('.row-name')?.textContent]));
    assert.deepEqual(await keys(),expected);
    const chatRows=await chats();
    assert.ok(chatRows.length>0);
    await page.click('#btn-settings');
    await page.click('#settings-tab-advanced');
    await page.waitForFunction(lang=>document.querySelector('#proxy-status')?.textContent.trim()===(lang==='ar'?'تعذرت قراءة الوكيل المحفوظ. أعد فتح هذه اللوحة للمحاولة مجددًا.':'Could not read the saved proxy. Reopen this panel to retry.'),{},lang);
    assert.equal(await page.$eval('#proxy-enabled',el=>el.disabled),true,'unavailable proxy remains disabled');
    const inAdvanced = await inspectReset(page);
    await page.click('#settings-tab-appearance');
    const inAppearance=await inspectReset(page);
    if(baseline){
      assert.deepEqual(inAdvanced,{inAppearance:false,inProxy:true,inRepair:false,disabled:true,rendered:true});
      assert.deepEqual(inAppearance,{inAppearance:false,inProxy:true,inRepair:false,disabled:true,rendered:false});
      console.log('BASELINE RED disabled/missing Appearance reset',lang,mode,inAdvanced,inAppearance);
    } else {
      assert.deepEqual(inAppearance,{inAppearance:true,inProxy:false,inRepair:false,disabled:false,rendered:true});
      assert.equal(await page.$eval('#reset-settings',el=>el.textContent.trim()),lang==='ar'?'إعادة ضبط المظهر':'Reset appearance');
      watch=true;
      // First cancellation is a control: no local keys change, no mutation.
      await page.focus('#reset-settings');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'reset-settings');
      const dismissal=new Promise(resolve=>page.once('dialog',async d=>{const prompt=d.message();await d.dismiss();resolve(prompt);}));
      const [prompt]=await Promise.all([dismissal,page.keyboard.press('Enter')]);
      assert.equal(prompt,lang==='ar'?'هل تريد إعادة مظهر هذا الملف الشخصي إلى الإعدادات الافتراضية؟':'Reset the appearance of this profile to its defaults?');
      assert.deepEqual(await keys(),expected,'cancelled reset changes nothing');
      page.once('dialog',d=>d.accept());
      await Promise.all([page.waitForNavigation({waitUntil:'networkidle2'}),page.keyboard.press('Enter')]);
      await page.waitForSelector('#chatlist [data-peer]',{visible:true});
      const after=await keys();
      assert.notEqual(after[0],'cinema','theme restored');
      assert.deepEqual(after.slice(1),[null,null,'1','1','telegram-light','expanded'],'only this profile appearance reset');
      assert.deepEqual(await chats(),chatRows,'existing chat list preserved');
      assert.deepEqual(writes,[],'no proxy/privacy/chat or other API mutation');
      // Refused proxy remains refused after reset: it was not silently cleared.
      await page.click('#btn-settings');
      await page.click('#settings-tab-advanced');
      await page.waitForFunction(()=>document.querySelector('#proxy-status')?.textContent.trim().length>0);
      assert.equal(await page.$eval('#proxy-enabled',el=>el.disabled),true);
      assert.deepEqual(writes,[]);
      watch=false;
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings[open]',{hidden:true});
    // Exercise the existing real login repair rendering path using an inert
    // synthetic status, as proxy-settings.js does. No actual proxy is contacted.
    await page.evaluate(()=>{
      const status={state:'error',error:'fixture unavailable',proxy_repair:true};
      state.status=status;
      renderLogin(status);
    });
    await page.waitForSelector('#proxy-repair #proxy-enabled',{visible:true});
    const repairState=await page.evaluate(()=>({
      enabled:document.querySelector('#proxy-enabled').checked,
      controlsEnabled:!document.querySelector('#proxy-enabled').disabled,
      testHidden:document.querySelector('#proxy-test').hidden,
      apiFormHidden:document.querySelector('#form-api').hidden,
    }));
    assert.deepEqual(repairState,{enabled:true,controlsEnabled:true,testHidden:true,apiFormHidden:true},'repair behavior unchanged');
    const repair=await inspectReset(page);
    if(baseline){
      assert.deepEqual(repair,{inAppearance:false,inProxy:true,inRepair:true,disabled:false,rendered:true});
      console.log('BASELINE RED reset exposed in signed-out repair',lang,mode,repair);
    } else {
      assert.deepEqual(repair,{inAppearance:true,inProxy:false,inRepair:false,disabled:false,rendered:false});
      watch=true;
      await page.click('#proxy-enabled');
      page.once('dialog',d=>d.dismiss());
      await page.click('#proxy-save');
      await page.waitForFunction(()=>document.querySelector('#proxy-enabled').checked);
      assert.deepEqual(writes,[],'cancelled proxy repair sent nothing');
      // Returning from repair puts only the proxy controls back in Advanced.
      await page.evaluate(()=>renderLogin({state:'need_phone'}));
      assert.equal(await page.$eval('#proxy-fields',el=>el.parentElement.id),'settings-panel-advanced');
      assert.equal(await page.$eval('#reset-settings',el=>!!el.closest('#settings-panel-appearance')),true);
      console.log('CANDIDATE PASS',lang,mode,width,'reset, preservation, repair and cancellation');
    }
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}
(async()=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});
  try {for(const lang of ['en','ar'])for(const mode of ['refused','malformed'])await run(browser,lang,mode,lang==='en'?1120:390);}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
