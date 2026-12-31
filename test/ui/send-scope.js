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
      const b = {key:'user:22',kind:'user',title:'Second test chat', username:'SecondFixture'};
      const make = (peer, id, text, out=false) => ({
        peer_key:peer, sender_key:out ? 'user:90' : peer, msg_id:id, ts:1765800000+id, out, text,
      });
      const initial = {
        [a.key]:[make(a.key,61,'First history'),make(a.key,62,'Another first chat message')],
        [b.key]:[make(b.key,71,'Second history'),make(b.key,72,'Another second chat message')],
      };
      const fixture = window.scopedSends = {calls:[], waiting:[], forwards:[], edits:[], make};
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
        if (url.pathname === '/api/forward') {
          fixture.forwards.push({scope:req.account_scope, body:req.body});
          fixture.waiting.push(reply);
          return;
        }
        if (url.pathname === '/api/edit') {
          fixture.edits.push(req.body);
          fixture.waiting.push(reply);
          return;
        }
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
    await page.reload({waitUntil:'networkidle2'});
    await open('user:11',61);
    const destination = '#palette-results [data-forward-to="user:22"]';
    await page.evaluate(() => {
      const m = state.messages.find(row => row.msg_id === 61);
      m.media_kind = 'photo';
      startForward(61);
    });
    await page.type('#palette-input', 'missing');
    assert.equal(await page.$$eval('[data-forward-to]:not([hidden])', rows => rows.length), 0);
    assert.equal(await page.$eval('#palette-count', el => el.textContent), 'No matching chats.');
    await page.$eval('#palette-input', el => { el.value = ''; });
    await page.type('#palette-input', '@secondfixture');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.forwardTo), 'user:22');
    await page.click('#forward-hide-caption');
    assert.equal(await page.$eval('#forward-hide-author', el => el.checked), true);
    await page.click('#forward-hide-author');
    assert.equal(await page.$eval('#forward-hide-caption', el => el.checked), false);
    await page.click('#forward-hide-caption');
    await page.click('#forward-silent');
    await page.click(destination);
    assert.deepEqual(await page.evaluate(() => scopedSends.forwards[0].body), {
      from:'user:11', to:'user:22', ids:[61], drop_author:true, drop_media_captions:true, silent:true,
    });
    await page.evaluate(() => scopedSends.waiting.shift()({messages:[scopedSends.make('user:22',81,'',true)]}));
    await page.evaluate(() => startForward(62));
    assert.equal(await page.$$eval('#forward-options input:checked', rows => rows.length), 0);
    assert.equal(await page.$eval('#forward-caption-option', el => el.hidden), true);
    await page.click('[data-forward-to="user:90"]');
    assert.deepEqual(await page.evaluate(() => scopedSends.forwards[1].body),
      {from:'user:11', to:'user:90', ids:[62]}, 'saved messages works without an existing dialog');
    await page.evaluate(() => {
      scopedSends.waiting.shift()({messages:[scopedSends.make('user:90',82,'',true)]});
      startForward(61);
    });
    await page.click('#forward-later');
    await page.click(destination);
    assert.equal(await page.evaluate(() => scopedSends.forwards.length), 2, 'blank schedules never send immediately');
    const at = await page.$eval('#forward-date', el => {
      const d = new Date(Date.now() + 3600000);
      el.value = new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,16);
      return new Date(el.value).getTime() / 1000;
    });
    await page.click(destination);
    assert.deepEqual(await page.evaluate(() => scopedSends.forwards[2].body),
      {from:'user:11',to:'user:22',ids:[61],schedule_date:at});
    await page.evaluate(date => scopedSends.waiting.shift()({scheduled:1,to:'user:22',schedule_date:date}), at);
    await page.evaluate(() => startForward(62));
    assert.deepEqual(await page.$eval('#forward-date', el => [el.hidden, el.value]), [true, '']);
    await page.reload({waitUntil:'networkidle2'});
    await open('user:11',61);
    await page.evaluate(() => { startSelect(62); toggleSelected(61); });
    await page.click('[data-sel="forward"]');
    await page.$eval(destination, button => { button.click(); button.click(); });
    assert.deepEqual(await page.evaluate(() => scopedSends.forwards), [
      {scope:'a'.repeat(32), body:{from:'user:11', to:'user:22', ids:[61,62]}},
    ], 'one ordered forward for the whole selection');
    await page.evaluate(() => scopedSends.waiting.shift()({messages:[81,82].map(id =>
      scopedSends.make('user:22',id,'Forwarded',true))}));
    await page.waitForFunction(() => !state.selectMode);
    await page.reload({waitUntil:'networkidle2'});
    await open('user:11',61);
    await page.evaluate(() => { startSelect(62); toggleSelected(61); });
    await page.click('[data-sel="forward"]');
    await page.click(destination);
    await page.evaluate(() => scopedSends.waiting.shift()({messages:[]}));
    await page.waitForFunction(() => !selectionBusy);
    assert.deepEqual(await page.evaluate(() => [state.selectMode, scopedSends.forwards.length]), [true,1],
      'an unconfirmed response neither claims success nor retries');
    for (const change of ['account', 'destination', 'source', 'deleted', 'timer', 'protected']) {
      await page.reload({waitUntil:'networkidle2'});
      await open('user:11',61);
      await page.evaluate(() => startForward([61,62]));
      await page.$eval(destination, (button, change) => {
        if (change === 'account') accountView.snapshot.scope = 'b'.repeat(32);
        if (change === 'destination') state.dialogs = state.dialogs.filter(row => row.peer.key !== 'user:22');
        if (change === 'source') state.chatLoad++;
        if (change === 'deleted') state.messages.find(m => m.msg_id === 62).deleted = true;
        if (change === 'protected') state.messages.find(m => m.msg_id === 62).noforwards = 'protected';
        if (change === 'timer') state.messages.find(m => m.msg_id === 62).ttl = 5;
        button.click();
      }, change);
      assert.deepEqual(await page.evaluate(() => scopedSends.forwards), [], 'do not forward a stale selection: ' + change);
    }
    await page.reload({waitUntil:'networkidle2'});
    await open('user:11',61);
    const result = await page.evaluate(async () => {
      const original = state.messages.find(m => m.msg_id === 61);
      startEdit(61);
      document.querySelector('#composer').value = 'Edited locally';
      const save = saveEdit();
      const duplicate = saveEdit();
      const submitted = scopedSends.edits.length;
      if (submitted !== 1) return {submitted};
      await duplicate;
      startEdit(62);
      document.querySelector('#composer').value = 'New draft';
      scopedSends.waiting.shift()({message: {...original, text:'Edited locally'}});
      await save;
      const draft = document.querySelector('#composer').value;
      const next = saveEdit();
      scopedSends.waiting.shift()({message: {...original, peer_key:'user:22', text:'Wrong chat'}});
      await next;
      const second = state.messages.find(m => m.msg_id === 62);
      const ack = saveEdit();
      scopedSends.waiting.shift()({ok:true});
      await ack;
      const editing = state.editing;
      const unconfirmed = state.messages.find(m => m.msg_id === 62) === second;
      const retry = saveEdit();
      scopedSends.waiting.shift()({message:{...second, out:true, text:'New draft', edit_ts:second.ts + 1}});
      await retry;
      return {submitted, draft, editing, unconfirmed, saved: state.editing === null &&
        state.messages.some(m => m.msg_id === 62 && m.text === 'New draft'),
        wrong:state.messages.some(m=>m.peer_key !== 'user:11')};
    });
    assert.deepEqual(result,{submitted:1,draft:'New draft',editing:62,unconfirmed:true,saved:true,wrong:false});
    assert.deepEqual(errors,[]);
    console.log('Text acknowledgements and retries cannot change another chat or account view, and newer reply choices survive.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode=1; });
