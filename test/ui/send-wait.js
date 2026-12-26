// A send Telegram will not take yet has to say how long.
//
// Slow mode answers a send with a wait. The row said it did not go and nothing
// said for how long, so the next press failed the same way. The Send button now
// carries the wait: it counts down, says the seconds, and comes back on its own.
// The second case here is a send that fails for another reason, which must keep
// the plain failure and must not put a countdown on the button.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

async function scopedWaits(browser, url, lang) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
  const errors = [], posts = [], held = [];
  let mode = 'peer';
  const a = { key:'user:12',kind:'user',id:12,title:'First contact' };
  const b = { key:'user:13',kind:'user',id:13,title:'Second contact' };
  const ready = { state:'ready', self:{id:90,first_name:'Synthetic owner'}, configured:true };
  const failed = {peer_key:b.key,msg_id:-901,text:'previous failed send',out:true,ts:1700000000,failed:true,sender_key:'user:90',media_json:'',media_kind:''};
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  page.on('pageerror', err => errors.push(err.message));
  try {
    await page.setRequestInterception(true);
    page.on('request', req => {
      const u = new URL(req.url());
      const answer = (body,status=200) => req.respond({status,contentType:'application/json',body:JSON.stringify(body)});
      switch (u.pathname) {
        case '/api/state': return answer(ready);
        case '/api/dialogs': return answer({dialogs:[a,b].map(p=>({peer:p,dialog:{peer_key:p.key,unread:0,read_inbox:0,top_message:0}}))});
        case '/api/messages': return answer({messages:u.searchParams.get('peer')===b.key?[failed]:[],peers:{[a.key]:a,[b.key]:b},next_before:0,read_inbox:0,read_inbox_known:true});
        case '/api/send': {
          const body=JSON.parse(req.postData()); posts.push(body);
          if (mode==='hold') { held.push(answer); return; }
          if (mode==='peer') return answer({error:'slow mode',retry_after:3,wait_scope:'peer'},429);
          if (mode==='bad') return answer({error:'malformed scope',retry_after:30,wait_scope:'invalid'},429);
          if (mode==='not429') return answer({error:'ordinary error',retry_after:30,wait_scope:'account'},502);
          return answer({error:'ordinary error'},502);
        }
        default: return req.continue();
      }
    });
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const open = async peer => {
      await page.waitForSelector('#chatlist [data-peer="'+peer.key+'"]',{visible:true});
      await page.click('#chatlist [data-peer="'+peer.key+'"]');
      await page.waitForFunction(k=>state.active===k && !!document.querySelector('#composer')?.getClientRects().length,{timeout:10000},peer.key);
      if (peer===b) await page.waitForSelector('.msg[data-id="-901"] .retry',{visible:true});
    };
    const waiting = () => page.evaluate(()=>Number(document.querySelector('#btn-send .send-wait')?.textContent||0));
    const awaitWait = async () => page.waitForFunction(()=>document.querySelector('#btn-send')?.classList.contains('send-waiting'),{timeout:8000});
    const waitPost = async n => {
      for(let i=0;i<100&&posts.length<n;i++) await pause(30);
      assert.equal(posts.length,n,lang+' expected POST count');
    };
    const enter = async text => {
      await page.click('#composer');
      await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
      await page.type('#composer',text);
      await page.keyboard.press('Enter');
    };
    await open(a);
    await enter('peer A');
    await awaitWait();
    mode='ordinary';
    await open(b);
    assert.equal(await waiting(),0,lang+' peer wait does not disable second chat');
    await enter('peer B stays usable');
    await waitPost(2);
    await page.waitForSelector('.msg.failed');
    await page.click('.msg[data-id="-901"] .retry');
    await waitPost(3);
    await open(a);
    await page.waitForFunction(()=>!document.querySelector('#btn-send')?.classList.contains('send-waiting'),{timeout:8000});
    // Three already-initiated requests. The first two report account waits
    // after navigation; the third reports only after session retirement.
    mode='hold';
    for(const text of ['long account wait','short late wait','retired account reply']) {
      const wanted=posts.length+1;
      await enter(text);
      await waitPost(wanted);
      await pause(25);
    }
    assert.equal(held.length,3);
    await open(b);
    await page.click('#composer');
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    await page.type('#composer','keep this draft');
    await held[0]({error:'flood wait',retry_after:30,wait_scope:'account'},429);
    await awaitWait();
    const before=posts.length;
    assert.ok(await waiting()>=27,lang+' account wait learned in A applies in B');
    await page.click('#btn-send').catch(()=>{});
    await page.click('#composer');
    await page.keyboard.press('Enter');
    await page.click('.msg[data-id="-901"] .retry');
    await pause(200);
    assert.equal(posts.length,before,lang+' trusted button/Enter/Retry blocked in B');
    assert.equal(await page.$eval('#composer',e=>e.value),'keep this draft');
    await held[1]({error:'shorter wait',retry_after:1,wait_scope:'account'},429);
    await pause(1100);
    assert.ok(await waiting()>=24,lang+' late shorter account wait cannot shorten longer wait');
    await page.evaluate(()=>{window.savedNow=Date.now;Date.now=()=>window.savedNow()+86400000;});
    await pause(1100);
    const forward=await waiting();
    assert.ok(forward>=22 && forward<=30,lang+' wall-clock forward jump must not clear wait');
    await page.evaluate(()=>{Date.now=()=>window.savedNow()-86400000;});
    await pause(1100);
    const backwards=await waiting();
    assert.ok(backwards>=20 && backwards<=forward,lang+' wall-clock backward jump must not extend wait');
    await page.evaluate(()=>{Date.now=window.savedNow;});
    assert.equal(posts.length,before,lang+' timer never retries automatically');
    // The real bridge event entry point also feeds the standalone renderer.
    // Sign-out and sign-in for the same account retire outstanding old replies.
    await page.evaluate(ready=>{
      window.__unoEvent('state',{state:'need_phone',configured:true});
      window.__unoEvent('state',ready);
    },ready);
    await open(b);
    await held[2]({error:'old session reply',retry_after:30,wait_scope:'account'},429);
    await pause(300);
    assert.equal(await waiting(),0,lang+' same-ID fresh session rejects retired reply and hold');
    mode='bad';
    await enter('invalid scope');
    await waitPost(before+1);
    await pause(300);
    assert.equal(await waiting(),0,lang+' invalid scope invents no wait');
    mode='not429';
    await enter('not a 429');
    await waitPost(before+2);
    await pause(300);
    assert.equal(await waiting(),0,lang+' non-429 error invents no wait');
    assert.deepEqual(errors,[]);
    console.log(lang+' scoped waits: peer independent; account learned across navigation blocks Send/Retry; monotonic/max/session retirement passed');
  } finally {
    await context.close();
  }
}

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8901/';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    const peer = { key: 'user:12', kind: 'user', id: 12, title: 'Empty contact', bot: false, self: false };
    const other = { key: 'user:13', kind: 'user', id: 13, title: 'Second contact', bot: false, self: false };
    let refuseWithWait = true;
    let waitSeconds = 3;
    const posts = [];
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
      switch (tail.pathname) {
        case '/api/state':
          return answer({ state: 'ready', self: { id: 90, first_name: 'Synthetic owner' }, configured: true });
        case '/api/dialogs':
          return answer({ dialogs: [peer, other].map((p) => ({ peer: p, dialog: { peer_key: p.key, unread: 0, read_inbox: 0, top_message: 0 } })) });
        case '/api/messages':
          return answer({ messages: [], peers: { [peer.key]: peer, [other.key]: other }, next_before: 0, read_inbox: 0, read_inbox_known: true });
        case '/api/send': {
          posts.push({ peer: JSON.parse(request.postData() || '{}').peer, text: JSON.parse(request.postData() || '{}').text });
          if (refuseWithWait) {
            return answer({ error: `too many attempts, Telegram asks you to wait ${waitSeconds} seconds`, retry_after: waitSeconds }, 429);
          }
          return answer({ error: 'Telegram refused this message' }, 502);
        }
        default:
          return request.continue();
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="user:12"]', { timeout: 20000 });
    await page.click('#chatlist [data-peer="user:12"]');
    await page.waitForSelector('#composer', { visible: true });

    const send = async (text) => {
      await page.click('#composer');
      await page.type('#composer', text);
      await page.keyboard.press('Enter');
    };

    await send('first try');
    await page.waitForFunction(() => document.querySelector('#btn-send')?.classList.contains('send-waiting'), { timeout: 8000 });
    const first = await page.evaluate(() => {
      const button = document.querySelector('#btn-send');
      return {
        disabled: button.disabled,
        badge: button.querySelector('.send-wait')?.textContent || '',
        label: button.getAttribute('aria-label') || '',
      };
    });
    assert.equal(first.disabled, true, 'Send stayed pressable during the wait');
    assert.ok(/^[123]$/.test(first.badge), `the badge showed ${JSON.stringify(first.badge)} instead of the seconds left`);
    assert.match(first.label, /Wait \ds/, `the label read ${JSON.stringify(first.label)}`);

    // The countdown has to end on its own: three seconds later the button is
    // back and the badge is gone.
    await page.waitForFunction(() => {
      const button = document.querySelector('#btn-send');
      return button && !button.classList.contains('send-waiting') && !button.querySelector('.send-wait');
    }, { timeout: 8000 });
    const cleared = await page.evaluate(() => document.querySelector('#btn-send').getAttribute('aria-label'));
    assert.equal(cleared, 'Send (Enter)', `after the wait the label read ${JSON.stringify(cleared)}`);

    // A failure that is not a wait keeps the plain failure and no countdown.
    refuseWithWait = false;
    await send('second try');
    await page.waitForFunction(() => document.querySelector('#messages .msg.failed') !== null, { timeout: 8000 });
    const afterFailure = await page.evaluate(() => document.querySelector('#btn-send').classList.contains('send-waiting'));
    assert.equal(afterFailure, false, 'an ordinary failure put a countdown on Send');

    assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);

    // The button is not the only way to send. Enter, Ctrl+Enter and Retry go
    // straight to the send path, so the wait has to be checked there too - a
    // guard that only greys a control is one the keyboard walks past.
    refuseWithWait = true;
    waitSeconds = 30;
    await send('blocked by the wait');
    await page.waitForFunction(() => document.querySelector('#btn-send')?.classList.contains('send-waiting'), { timeout: 8000 });
    const before = posts.length;
    await page.click('#composer');
    await page.type('#composer', 'typed during the wait');
    await page.keyboard.press('Enter');
    await new Promise((done) => setTimeout(done, 600));
    assert.equal(posts.length, before, 'Enter sent a message while the chat was waiting');
    const kept = await page.evaluate(() => document.querySelector('#composer').value);
    assert.equal(kept, 'typed during the wait', `the draft was ${JSON.stringify(kept)} instead of what was typed`);

    // Two chats wait at once and neither may overwrite the other: a wait on one
    // chat is not a wait on the next.
    await page.click('#chatlist [data-peer="user:13"]');
    await page.waitForSelector('#composer', { visible: true });
    await send('second chat');
    await page.waitForFunction(() => document.querySelector('#btn-send')?.classList.contains('send-waiting'), { timeout: 8000 });
    await page.click('#chatlist [data-peer="user:12"]');
    await new Promise((done) => setTimeout(done, 400));
    const firstStillWaiting = await page.evaluate(() => document.querySelector('#btn-send')?.classList.contains('send-waiting'));
    assert.equal(firstStillWaiting, true, 'the first chat lost its wait when another chat was refused');

    for (const lang of ['en','ar']) await scopedWaits(browser,url,lang);
    console.log('A refused send counts down on Send and comes back on its own; an ordinary failure does not; the keyboard cannot send past a wait, and two chats wait independently.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
