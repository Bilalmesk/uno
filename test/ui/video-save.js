const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu',
      '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'],
    defaultViewport: { width: 1000, height: 760 },
  });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => {
      const scope = 'a'.repeat(32);
      const peer = (id) => ({key:`user:${id}`, kind:'user', title:`Contact ${id}`});
      const dialogs = [1,2].map(id=>({peer:peer(id),dialog:{peer_key:`user:${id}`,order_ts:id}}));
      window.saves = [];
      window.plays = [];
      if (location.search.includes('arabic')) localStorage.setItem('uno-lang', 'ar');
      window.completedVideoSave = [];
      window.ipc = {postMessage(raw) {
        const req = JSON.parse(raw);
        const answer = (body, status=200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
        if (req.path === '/api/accounts/bootstrap') return answer({active:'primary',scope,profiles:[{id:'primary',label:'Demo'}]});
        if (req.path === '/api/state') return answer({state:'ready',self:{id:90},configured:true});
        if (req.path === '/api/dialogs') return answer({dialogs});
        if (req.path.startsWith('/api/messages')) {
          const p = new URL(req.path,location.href).searchParams.get('peer');
          return answer({messages:[{peer_key:p,msg_id:12,ts:100,media_kind:'video',media_json:'{"name":"sample.webm","size":1000,"duration":61,"w":720,"h":1280}'},
            {peer_key:p,msg_id:13,ts:90,media_kind:'video',ttl:60},
            {peer_key:p,msg_id:14,ts:80,media_kind:'voice'},
            {peer_key:p,msg_id:15,ts:70,media_kind:'video',deleted:true}]});
        }
        if (req.path.startsWith('/api/play')) window.plays.push(req);
        if (req.path === '/api/video/save') {
          window.saves.push(req);
          window.completedVideoSave.push(answer);
          return;
        }
        return answer({});
      }};
    });
    const base = process.argv[2] || 'http://127.0.0.1:18680/';
    await page.goto(base);
    await page.waitForSelector('#chatlist [data-peer="user:1"]');
    const open = p => page.click(`#chatlist [data-peer="${p}"]`);
    const button = 'button[data-video-save]';
    await open('user:1');
    await page.waitForSelector(button);
    assert.equal(await page.$$eval(button,x=>x.length),1);
    assert.deepEqual(await page.evaluate(()=>[window.saves,window.plays]), [[],[]]);
    const play = '.msg[data-id="12"] .play.video';
    const surface = '.msg[data-id="12"] .video-surface';
    const clickDownload = async () => { await page.hover(surface); await page.click(button); };
    assert.equal(await page.$eval(`.video-surface.is-portrait > ${button}`, el => el.textContent.trim()), 'Download video');
    assert.equal(await page.$eval(button, el => el.previousElementSibling.matches('.play.video')), true,
      'download is a sibling after Play, never a button nested inside Play');
    assert.equal(await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches), true);
    assert.match(await page.$eval('.msg[data-id="12"] .poster-dur', el => el.textContent), /1:01/);
    await page.mouse.move(1, 1);
    const opacity = () => page.$eval(button, el => getComputedStyle(el).opacity);
    const posterHeight = () => page.$eval(surface, el => el.getBoundingClientRect().height);
    const atRest = await posterHeight();
    assert.equal(await opacity(), '0', 'mouse-first card hides the action at rest');
    await page.hover(surface);
    assert.equal(await opacity(), '1', 'hover reveals the action');
    assert.equal(await posterHeight(), atRest, 'revealing Download reserves no extra row');
    assert.ok(await page.$eval(button, el => {
      const r = el.getBoundingClientRect(), poster = el.previousElementSibling.getBoundingClientRect();
      return r.top >= poster.top && r.bottom <= poster.bottom && r.right <= poster.right && r.left >= poster.left;
    }), 'download sits on the poster');
    await page.mouse.move(1, 1);
    assert.equal(await opacity(), '0');
    await page.focus(play);
    await page.keyboard.press('Tab');
    assert.ok(await page.$eval(button, el => el === document.activeElement));
    assert.equal(await opacity(), '1', 'tabbing to Download reveals it without a mouse');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.saves.length === 1);
    assert.deepEqual(await page.evaluate(()=>{const r=window.saves[0]; return [r.path,r.method,r.account_scope,r.body,r.picked_video];}),
      ['/api/video/save','POST','a'.repeat(32),{peer:'user:1',msg_id:12,format:'webm'},null]);
    assert.equal(await page.$eval(button,el=>el.getAttribute('aria-disabled')), 'true');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>window.saves.length), 1);
    await page.evaluate(()=>renderMessages());
    assert.equal(await page.$eval(button,el=>el.getAttribute('aria-busy')), 'true');
    assert.ok(await page.$eval(button,el=>el===document.activeElement));
    await page.evaluate(() => window.completedVideoSave.shift()({cancelled:true}));
    await page.waitForFunction((selector)=>!document.querySelector(selector).hasAttribute('aria-busy'),{},button);
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('Video saved.')), false);
    await clickDownload();
    await page.waitForFunction(()=>window.saves.length===2);
    await open('user:2');
    await page.waitForSelector(`${button}[data-peer="user:2"]`);
    await page.evaluate(()=>window.completedVideoSave.shift()({ok:true}));
    await page.waitForFunction(()=>videoSaves.size===0);
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('Video saved.')), false);
    await clickDownload();
    await page.waitForFunction(()=>window.saves.length===3);
    await page.evaluate(()=>window.completedVideoSave.shift()({ok:true}));
    await page.waitForFunction(()=>document.body.textContent.includes('Video saved.'));
    await clickDownload();
    await page.waitForFunction(()=>window.saves.length===4);
    await page.evaluate(()=>window.completedVideoSave.shift()({error:'Telegram does not allow saving this video.'}, 403));
    await page.waitForFunction(()=>document.body.textContent.includes('Telegram does not allow saving this video.'));
    assert.equal(await page.evaluate(()=>window.plays.length), 0, 'download denial must not try another media route');

    await page.setViewport({width: 379,height: 700,hasTouch: true});
    await page.goto(new URL('?arabic#peer=user:1',base).href);
    await page.waitForSelector(`.video-surface ${button}`,{visible:true});
    assert.equal(await page.$eval(button,el=>el.textContent.trim()), 'تنزيل الفيديو');
    assert.equal(await page.$eval('html',el=>el.dir), 'rtl');
    assert.equal(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches), true);
    assert.equal(await opacity(), '1', 'touch users can see Download without a hover');
    assert.ok(await page.$eval(button,el=>{
      const r=el.getBoundingClientRect(), card=el.closest('.video-surface').getBoundingClientRect();
      return r.width > 70 && r.height >= 44 && r.left >= card.left - 1 && r.right <= card.right + 1 &&
        card.left >= 0 && card.right <= innerWidth;
    }), 'download control overflows the Arabic video card');
    const standalone = await browser.newPage();
    await standalone.goto(base);
    await standalone.waitForSelector('#chatlist [data-peer="user:1"]');
    await standalone.click('#chatlist [data-peer="user:1"]');
    await standalone.waitForSelector('.play.video');
    assert.equal(await standalone.$(button),null,'standalone web app presented a native-only action');
    await standalone.close();
    console.log('Download video is visible, keyboard-accessible, scoped, and nonautomatic in English and Arabic; picker cancel, denial, stale completion and standalone remain safe.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode=1; });
