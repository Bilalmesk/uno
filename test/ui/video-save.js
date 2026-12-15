const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1000, height: 760 },
  });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => {
      const scope = 'a'.repeat(32);
      const peer = (id) => ({key:`user:${id}`, kind:'user', title:`Contact ${id}`});
      const dialogs = [1,2].map(id=>({peer:peer(id),dialog:{peer_key:`user:${id}`,order_ts:id}}));
      window.saves = [];
      window.completedVideoSave = [];
      window.ipc = {postMessage(raw) {
        const req = JSON.parse(raw);
        const answer = (body, status=200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
        if (req.path === '/api/accounts/bootstrap') return answer({active:'primary',scope,profiles:[{id:'primary',label:'Demo'}]});
        if (req.path === '/api/state') return answer({state:'ready',self:{id:90},configured:true});
        if (req.path === '/api/dialogs') return answer({dialogs});
        if (req.path.startsWith('/api/messages')) {
          const p = new URL(req.path,location.href).searchParams.get('peer');
          return answer({messages:[{peer_key:p,msg_id:12,ts:100,media_kind:'video',media_json:'{"name":"sample.webm","size":1000}'},
            {peer_key:p,msg_id:13,ts:90,media_kind:'video',ttl:60},
            {peer_key:p,msg_id:14,ts:80,media_kind:'voice'}]});
        }
        if (req.path === '/api/video/save') {
          window.saves.push(req);
          window.completedVideoSave.push(answer);
          return;
        }
        return answer({});
      }};
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:18680/');
    await page.waitForSelector('#chatlist [data-peer="user:1"]');
    const open = p => page.click(`#chatlist [data-peer="${p}"]`);
    const button = 'button[data-video-save]';
    await open('user:1');
    await page.waitForSelector(button);
    assert.equal(await page.$$eval(button,x=>x.length),1);
    assert.deepEqual(await page.evaluate(()=>window.saves), []);
    await page.click(button);
    await page.waitForFunction(() => window.saves.length === 1);
    assert.deepEqual(await page.evaluate(()=>{const r=window.saves[0]; return [r.path,r.method,r.account_scope,r.body,r.picked_video];}),
      ['/api/video/save','POST','a'.repeat(32),{peer:'user:1',msg_id:12,format:'webm'},null]);
    assert.equal(await page.$eval(button,el=>el.disabled), true);
    await page.evaluate(() => window.completedVideoSave.shift()({cancelled:true}));
    await page.waitForFunction((selector)=>!document.querySelector(selector).disabled,{},button);
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('Video saved.')), false);
    await page.click(button);
    await page.waitForFunction(()=>window.saves.length===2);
    await open('user:2');
    await page.waitForSelector(`${button}[data-peer="user:2"]`);
    await page.evaluate(()=>window.completedVideoSave.shift()({ok:true}));
    await page.waitForFunction(()=>videoSaves.size===0);
    assert.equal(await page.evaluate(()=>document.body.textContent.includes('Video saved.')), false);
    await page.click(button);
    await page.waitForFunction(()=>window.saves.length===3);
    await page.evaluate(()=>window.completedVideoSave.shift()({ok:true}));
    await page.waitForFunction(()=>document.body.textContent.includes('Video saved.'));
    console.log('Video Save is explicit, scoped to exact peer/message, does not include a destination, handles picker cancel, and ignores stale completion.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode=1; });
