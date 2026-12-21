const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:18692/', {waitUntil:'domcontentloaded'});
    // DOMContentLoaded is earlier than enterApp's own dialog snapshot.
    await page.waitForFunction(() => state.status?.state === 'ready' && Boolean(state.about?.version) &&
      !pendingDialogSnapshot && document.querySelector('#chatlist .row[data-peer]'));
    const got = await page.evaluate(async () => {
      // Work with the shipped reducer, renderer and refresh function, using
      // only synthetic messages and a held dialog snapshot.
      state.status = {state:'ready',self:{id:90}};
      state.active = null;
      state.folder = 'all';
      const key = 'user:5';
      const message = (id, ts, text, edit_ts=0) => ({peer_key:key,msg_id:id,ts,text,edit_ts});
      const other = {peer:{key:'user:6',kind:'user',title:'Other'},
        dialog:{top_message:18,order_ts:100,unread:0},last:{peer_key:'user:6',msg_id:18,ts:100,text:'other'}};
      const dialog = (last=message(44,120,'latest'), unread=1) => ({
        peer:{key,kind:'user',title:'Edited chat'},
        dialog:{top_message:last.msg_id,order_ts:last.ts,unread},last,
      });
      const initial = () => ({dialogs:[dialog(),structuredClone(other)]});
      const summary = () => {
        const row=state.dialogs.find(x=>x.peer.key===key);
        return [row.last.text,row.dialog.order_ts,row.dialog.unread,
          [...document.querySelectorAll('#chatlist .row')].map(x=>x.dataset.peer)];
      };
      const event = (m,edited=false,peer=key) => handleEvent('message',{peer_key:peer,message:m,edited});
      const results = [];
      applyDialogs(initial());
      event(message(43,60,'edited history',130),true);
      results.push(summary());
      event(message(44,120,'edited preview',131),true);
      event(message(44,120,'outdated same ID',0));
      event(message(44,120,'older edit delivery',129),true);
      event(message(21,10,'old new-message delivery'));
      event({...message(99,500,'foreign peer'),peer_key:'user:99'});
      results.push(summary());
      event(message(45,140,'genuine new message'));
      event(message(45,140,'genuine new message'));
      results.push(summary());

      const nativeFetch = window.fetch;
      let intercept = null;
      window.fetch = (url, options) => {
        if (String(url) !== '/api/dialogs' || !intercept) return nativeFetch(url, options);
        const request = intercept;
        intercept = null;
        return new Promise(resolve => { request.respond = body => resolve(Response.json(body)); });
      };
      const hold = label => {
        // Only this specific synchronous start owns a held response. Other
        // requests (including future startup/event refreshes) go to the stub.
        const request = {label};
        intercept = request;
        try { request.done = refreshDialogs(); }
        finally { intercept = null; }
        if (!request.respond) throw new Error(`No dialog request was captured for "${label}"`);
        return request;
      };
      const finish = async (request, body) => {
        let timer;
        try {
          request.respond(body);
          await Promise.race([request.done, new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Dialog case "${request.label}" did not finish`)), 3000);
          })]);
        } finally {
          clearTimeout(timer);
        }
      };
      try {
        const stale = {dialogs:[dialog(message(45,140,'genuine new message'),2),structuredClone(other)]};
        const inFlight = hold('edit while loading');
        event(message(45,140,'edited while loading',150),true);
        // A real unrelated GET must reach the fixture core without consuming
        // the held response owned by the explicitly started refresh.
        const incidental = await fetch('/api/dialogs', {signal: AbortSignal.timeout(3000)});
        if (!incidental.ok || !Array.isArray((await incidental.json()).dialogs)) {
          throw new Error('Unrelated dialog fetch did not reach the fixture core');
        }
        await finish(inFlight, stale);
        results.push(summary());
        const includesNew = hold('snapshot already includes live arrival');
        const newMsg = message(46,155,'next message');
        event(newMsg);
        await finish(includesNew, {dialogs:[dialog(newMsg,3),structuredClone(other)]});
        results.push(summary());
        const outdated = hold('superseded snapshot');
        const current = hold('latest snapshot');
        await finish(current, {dialogs:[dialog(message(47,175,'fresh snapshot'),4),structuredClone(other)]});
        await finish(outdated, initial());
        results.push(summary());
        const obsoleteProfile = hold('obsolete profile snapshot');
        accountView.snapshot = {scope:'next profile'};
        applyDialogs({dialogs:[dialog(message(51,200,'different profile'),5),structuredClone(other)]});
        await finish(obsoleteProfile, initial());
        results.push(summary());

        state.active = key;
        state.messages = [message(51,200,'shown message')];
        event(message(15,10,'unloaded history edit',210),true);
        results.push(state.messages.map(m=>m.msg_id));
      } finally {
        window.fetch = nativeFetch;
      }
      return results;
    });
    // The list draws Saved Messages above the chats that have an order, from
    // the account's own self peer, before that chat exists (#418). This fixture
    // signs in as id 90 and reports no self dialog, so it is the first row.
    const keys = ['user:90','user:5','user:6'];
    assert.deepEqual(got, [
      ['latest',120,1,keys],
      ['edited preview',120,1,keys],
      ['genuine new message',140,2,keys],
      ['edited while loading',140,2,keys],
      ['next message',155,3,keys],
      ['fresh snapshot',175,4,keys],
      ['different profile',200,5,keys],
      [51],
    ]);
    console.log('Only the exact latest edit refreshes the preview; no reordering, duplicate unread, or stale snapshot rollback.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
