const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: {width:1200, height:800},
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.evaluateOnNewDocument(() => {
      const a = {key:'user:11',kind:'user',title:'First test chat'};
      const b = {key:'user:22',kind:'user',title:'Second test chat'};
      const make = (peer, id, text, out=false) => ({
        peer_key:peer, sender_key:out ? 'user:90' : peer, msg_id:id, ts:1765800000+id, out, text,
      });
      const initial = {
        [a.key]:[make(a.key,61,'First history'),make(a.key,62,'Another first chat message')],
        [b.key]:[make(b.key,71,'Second history'),make(b.key,72,'Another second chat message')],
      };
      const fixture = window.scopedSends = {calls:[], waiting:[], make};
      window.ipc = {postMessage(raw) {
        const req = JSON.parse(raw);
        const url = new URL(req.path, location.href);
        const reply = (body, status=200) => queueMicrotask(() => window.__unoReply(req.id,status,body,req.account_scope));
        if (url.pathname === '/api/accounts/bootstrap') return reply({active:'primary',scope:'a'.repeat(32),
          profiles:[{id:'primary',label:'Local fixture'}]});
        if (url.pathname === '/api/state') return reply({state:'ready',configured:true,self:{id:90,first_name:'Fixture'}});
        if (url.pathname === '/api/dialogs') return reply({dialogs:[a,b].map((p,i) => ({
          peer:p, dialog:{peer_key:p.key,order_ts:10-i,unread:0}, last:initial[p.key][0],
        }))});
        if (url.pathname === '/api/messages') return reply({messages:initial[url.searchParams.get('peer')] || []});
        if (url.pathname === '/api/send') {
          fixture.calls.push({scope:req.account_scope, body:req.body});
          fixture.waiting.push(reply);
          return;
        }
        return reply({});
      }};
    });
    await page.goto(process.argv[2], {waitUntil:'networkidle2'});
    await page.waitForSelector('#chatlist [data-peer="user:11"]');
    const open = async (peer,id) => {
      await page.click('#chatlist [data-peer="' + peer + '"]');
      await page.waitForSelector('.msg[data-id="' + id + '"]');
    };
    const chooseReply = async id => {
      const row = '.msg[data-id="' + id + '"]';
      await page.hover(row);
      await page.click(row + ' [data-act="reply"]');
      await page.waitForSelector('#reply-bar:not([hidden])');
    };
    const type = async text => {
      await page.focus('#composer');
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await page.type('#composer', text);
    };
    const send = async (text,n) => {
      await type(text);
      await page.click('#btn-send');
      await page.waitForFunction(count => window.scopedSends.calls.length === count, {}, n);
    };
    const finish = async (code,id) => {
      await page.evaluate(({code,id}) => {
        const fixture = window.scopedSends;
        const {body} = fixture.calls.at(-1);
        fixture.waiting.shift()(code === 200
          ? (id === null ? {} : {message:fixture.make(body.peer,id,body.text,true)})
          : {error:'Synthetic send failed'}, code);
      }, {code,id});
      // Let the promise and DOM continuation run, not an arbitrary network delay.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    };
    const replyText = () => page.$eval('#reply-bar', el => el.hidden ? null : el.textContent);
    // Only drive the existing retry implementation here. Its button wiring
    // and whether an ambiguous failure may retry are separate concerns.
    const retryFailedText = () => page.$eval('.msg.failed', row => { void retrySend(Number(row.dataset.id)); });

    await open('user:11',61);
    await send('First chat only',1);
    await page.waitForSelector('.msg.pending');
    await open('user:22',71);
    await chooseReply(71);
    await type('Local second-chat draft');
    const expectedReply = await replyText();
    await finish(200,201);
    assert.equal(await page.$('.msg[data-id="201"]'), null, 'late confirmation must not appear in the other chat');
    assert.equal(await replyText(), expectedReply, 'late confirmation must not cancel the other chat reply');
    assert.equal(await page.$eval('#composer', el => el.value),'Local second-chat draft');
    assert.match(await page.$eval('#chatlist [data-peer="user:22"]',el => el.textContent), /Second history/);

    await open('user:11',61);
    await chooseReply(61);
    await send('Reply to first item',2);
    await chooseReply(62);
    const newReply = await replyText();
    await finish(200,202);
    await page.waitForSelector('.msg[data-id="202"]');
    assert.equal(await replyText(),newReply, 'success for an older send keeps a newly selected reply');

    await send('Retry stays in first chat',3);
    await finish(502,0);
    await page.waitForSelector('.msg.failed .retry');
    await retryFailedText();
    await page.waitForFunction(() => window.scopedSends.calls.length === 4);
    await open('user:22',71);
    await finish(200,203);
    assert.equal(await page.$('.msg[data-id="203"]'), null, 'late explicit retry must not appear in the other chat');

    await open('user:11',61);
    await send('Accepted without a replacement bubble',5);
    await finish(502,0);
    await page.waitForSelector('.msg.failed');
    await retryFailedText();
    await page.waitForFunction(() => window.scopedSends.calls.length === 6);
    await finish(200,null);
    assert.deepEqual(await page.$$eval('.msg', rows => rows.filter(r =>
      r.textContent.includes('Accepted without a replacement bubble')).map(r => ({
      pending:r.classList.contains('pending'), failed:r.classList.contains('failed'),
    }))), [{pending:false,failed:false}], 'a successful acknowledgement without a replacement keeps the original bubble');

    await send('Retired scope acknowledgement',7);
    await page.evaluate(() => { accountView.snapshot = {...accountView.snapshot,scope:'b'.repeat(32)}; });
    await finish(200,204);
    assert.equal(await page.$('.msg[data-id="204"]'), null, 'the previous scope result must not be applied to the same chat key');
    const calls = await page.evaluate(() => window.scopedSends.calls);
    assert.ok(calls.every(r => r.scope === 'a'.repeat(32) && r.body.peer === 'user:11'));
    assert.equal(calls[1].body.reply_to, 61);
    assert.equal(calls[2].body.reply_to, calls[3].body.reply_to, 'retry keeps its own reply destination');
    assert.deepEqual(errors,[]);
    console.log('Text acknowledgements and retries cannot change another chat or account view, and newer reply choices survive.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode=1; });
