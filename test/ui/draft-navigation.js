const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: {width:1200,height:800},
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(() => {
      const a = {key:'user:11',kind:'user',title:'First draft fixture'};
      const b = {key:'user:22',kind:'user',title:'Second draft fixture'};
      localStorage.setItem('uno-draft:user:22','Existing second draft');
      const fixture = window.draftTest = {posts:[], drafts:[], timers:new Map(), hold:false};
      const timer = window.setTimeout.bind(window), cancel = window.clearTimeout.bind(window);
      let count = 0;
      // Hold the regular debounce so the test does not depend on CDP click timing.
      window.setTimeout = (callback, duration, ...args) => {
        if (!fixture.hold || duration !== 250) return timer(callback,duration,...args);
        const id = --count;
        fixture.timers.set(id, () => callback(...args));
        return id;
      };
      window.clearTimeout = id => id < 0 ? fixture.timers.delete(id) : cancel(id);
      fixture.release = () => {
        const tasks = [...fixture.timers.values()];
        fixture.timers.clear();
        for (const task of tasks) task();
      };
      window.confirm = () => true;
      window.ipc = {postMessage(raw) {
        const req = JSON.parse(raw), url = new URL(req.path, location.href);
        const reply = (body, status=200) => queueMicrotask(() => window.__unoReply(req.id,status,body,req.account_scope));
        if (req.method === 'POST') fixture.posts.push(req.path);
        if (req.method === 'POST' && url.pathname === '/api/draft') fixture.drafts.push({ ...(req.body || {}), scope: req.account_scope });
        if (url.pathname === '/api/accounts/bootstrap') return reply({active:'primary',scope:'a'.repeat(32),
          profiles:[{id:'primary',label:'Primary fixture'}]});
        if (url.pathname === '/api/auth/logout') { fixture.finishLogout = () => reply({state:'need_phone',configured:true}); return; }
        if (url.pathname === '/api/state') return reply({state:'ready',configured:true,self:{id:90,first_name:'Fixture'}});
        if (url.pathname === '/api/dialogs') return reply({dialogs:[a,b].map((p,i) => ({
          peer:p,dialog:{peer_key:p.key,order_ts:10-i,unread:0},
        }))});
        if (url.pathname === '/api/messages') {
          const peer = url.searchParams.get('peer');
          return reply({messages:[{peer_key:peer,sender_key:peer,msg_id:peer===a.key?61:71,ts:1765800000,text:'Fixture history'}]});
        }
        return reply({});
      }};
    });
    await page.goto(process.argv[2], {waitUntil:'networkidle2'});
    const open = async (peer,id) => {
      const row = '#chatlist [data-peer="' + peer + '"]';
      await page.waitForSelector(row);
      await page.click(row);
      await page.waitForSelector('.msg[data-id="' + id + '"]');
    };
    const type = async text => {
      await page.evaluate(() => { window.draftTest.hold=true; });
      await page.focus('#composer');
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      if (text) await page.type('#composer',text);
      await page.evaluate(() => { window.draftTest.hold=false; });
    };
    const composer = () => page.$eval('#composer', el => el.value);
    const stored = key => page.evaluate(key => localStorage.getItem(key),key);
    const release = () => page.evaluate(() => window.draftTest.release());
    const aKey = 'uno-draft:user:11';

    await open('user:11',61);
    await type('Fresh text before switching');
    assert.equal(await stored(aKey),null);
    await page.click('#btn-emoji');
    await open('user:22',71);
    assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true, 'clicking another chat closes the picker');
    await release();
    // The typing above owed a server draft for user:11 on the slower debounce.
    // Wait for it to arrive rather than reading the array and hoping: a row that
    // asserts `every` over an empty array passes without proving anything, which
    // is worse than a row that is missing.
    await page.waitForFunction(() => (window.draftTest.drafts || []).length >= 1, { timeout: 8000 })
      .catch(() => {});
    const serverDrafts = await page.evaluate(() => window.draftTest.drafts || []);
    assert.ok(serverDrafts.length >= 1, 'the typing posted a server draft: ' + JSON.stringify(serverDrafts));
    assert.ok(serverDrafts.every(d => d.scope === 'a'.repeat(32) && d.peer === 'user:11'),
      'every server draft so far belongs to the primary profile on user:11: ' + JSON.stringify(serverDrafts));
    // The scope guard, exercised on its own. A flush whose item was typed under
    // another profile must post nothing: without the guard the text would reach
    // Telegram under whoever is signed in now, which is a leak the profile-switch
    // rows below can only observe indirectly.
    const guardedBefore = serverDrafts.length;
    await page.evaluate(() => {
      void flushServerDraft({ peer: 'user:11', account: signedInAccount(), scope: 'b'.repeat(32), text: 'Wrong profile draft' });
    });
    await new Promise((r) => setTimeout(r, 400));
    const guarded = await page.evaluate(() => window.draftTest.drafts || []);
    assert.equal(guarded.length, guardedBefore, 'a draft typed under another profile posted nothing: ' + JSON.stringify(guarded));
    assert.ok(!guarded.some(d => /Wrong profile draft/.test(d.text || '')), 'the wrong-profile text never reached the server: ' + JSON.stringify(guarded));
    assert.equal(await composer(),'Existing second draft');
    assert.equal(await stored('uno-draft:user:22'),'Existing second draft');
    await open('user:11',61);
    assert.equal(await composer(),'Fresh text before switching','leaving must save the pending draft to its original chat');

    await type('');
    await page.focus('#btn-emoji');
    await page.keyboard.press('Space');
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true, 'keyboard navigation leaves the picker');
    await page.keyboard.press('Escape');
    await open('user:22',71);
    await open('user:11',61);
    await page.click('#btn-emoji');
    // A history reload or app navigation can replace the chat without a focus event.
    await page.evaluate(() => openPeer('user:22'));
    assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true, 'a new chat retires the old picker');
    await page.$eval('#emoji-pop button', el => el.click());
    assert.equal(await composer(), 'Existing second draft', 'a late picker click must not reach the next draft');
    await release();
    await open('user:11',61);
    assert.equal(await composer(),'','an intentional empty draft clears the old saved draft before switching');

    await page.evaluate(() => localStorage.setItem('uno-draft:user:11','Existing profile draft'));
    await type('Do not copy this across profiles');
    await page.click('#btn-emoji');
    const newKey = 'uno-profile:' + 'b'.repeat(32) + ':uno-draft:user:11';
    await page.evaluate(() => {
      window.firstDraftAccount = accountView.snapshot;
      accountView.snapshot = {...accountView.snapshot, active:'b'.repeat(32), scope:'b'.repeat(32)};
    });
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#emoji-pop', el => el.hidden), true);
    assert.equal(await composer(),'Do not copy this across profiles');
    await open('user:22',71);
    await release();
    assert.equal(await stored(aKey),'Existing profile draft');
    assert.equal(await stored(newKey),null,'a retired draft cannot write under a new profile with the same user ID');

    await page.evaluate(() => { accountView.snapshot = window.firstDraftAccount; });
    await open('user:11',61);
    await type('Do not save this after confirming sign-out');
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.click('#settings-tab-account');
    await page.click('#btn-logout');
    await page.waitForFunction(() => typeof window.draftTest.finishLogout === 'function');
    await release();
    assert.equal(await stored(aKey),'Existing profile draft','confirmed sign-out cancels, rather than flushing, the debounce');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#settings').open);
    await type('Do not start a new autosave during sign-out');
    await release();
    assert.equal(await stored(aKey),'Existing profile draft','the composer cannot restart draft autosave while confirmed sign-out is pending');
    await page.evaluate(() => window.draftTest.finishLogout());
    await page.waitForFunction(() => state.status?.state === 'need_phone');
    assert.equal(await stored(aKey),'Existing profile draft','existing persisted draft policy is unchanged');
    // The flow ends signed out, so the claim that belongs here is the negative
    // one, and it holds whatever the timing was: nothing from a retired profile,
    // a sign-out or a cleared draft reached the server, and no message was sent
    // or edited. The positive side - a draft does get posted, under the profile
    // that typed it - is asserted above at the point it is owed, and proved end
    // to end by draft-sync.js.
    const posted = await page.evaluate(() => window.draftTest.posts);
    assert.ok(!posted.some(p => /^\/api\/(send|edit|upload)/.test(p)), 'no send, edit or upload from draft typing: ' + JSON.stringify(posted));
    const drafts = await page.evaluate(() => window.draftTest.drafts || []);
    assert.ok(!drafts.some(d => /Do not (copy|save|start)/.test(d.text || '')), 'a retired, signing-out or cleared draft never reached the server: ' + JSON.stringify(drafts));
    assert.ok(drafts.every(d => d.scope === 'a'.repeat(32) && d.peer === 'user:11'),
      'no server draft was ever posted outside the primary profile on user:11: ' + JSON.stringify(drafts));
    assert.deepEqual(errors,[]);
    console.log('Rapid draft navigation, deliberate clearing, same-ID profile isolation and sign-out cancellation passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode=1; });
