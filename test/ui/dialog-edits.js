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
      let waiters = [];
      window.fetch = (url, options) => String(url)==='/api/dialogs'
        ? new Promise((resolve) => waiters.push((body) => resolve(Response.json(body))))
        : nativeFetch(url,options);
      try {
        const stale = {dialogs:[dialog(message(45,140,'genuine new message'),2),structuredClone(other)]};
        const inFlight = refreshDialogs();
        event(message(45,140,'edited while loading',150),true);
        waiters.shift()(stale);
        await inFlight;
        results.push(summary());
        const includesNew = refreshDialogs();
        const newMsg = message(46,155,'next message');
        event(newMsg);
        waiters.shift()({dialogs:[dialog(newMsg,3),structuredClone(other)]});
        await includesNew;
        results.push(summary());
        const outdated = refreshDialogs();
        const current = refreshDialogs();
        const finishOld = waiters.shift(), finishCurrent = waiters.shift();
        finishCurrent({dialogs:[dialog(message(47,175,'fresh snapshot'),4),structuredClone(other)]});
        await current;
        finishOld(initial());
        await outdated;
        results.push(summary());
        const obsoleteProfile = refreshDialogs();
        const finishOldProfile = waiters.shift();
        accountView.snapshot = {scope:'next profile'};
        applyDialogs({dialogs:[dialog(message(51,200,'different profile'),5),structuredClone(other)]});
        finishOldProfile(initial());
        await obsoleteProfile;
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
    const keys = ['user:5','user:6'];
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
