const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const base = 'http://127.0.0.1:8945/';
const pause = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', defaultViewport: {width: 1100, height: 760},
    args: ['--no-sandbox', '--disable-gpu']
  });
  async function scenario(moved) {
    const page = await browser.newPage();
    const peer = 'channel:' + (moved ? 815 : 814);
    const held = [], asks = [], reads = [], errors = [];
    const row = '#chatlist .row[data-peer="' + peer + '"]';
    page.on('pageerror', e => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', async req => {
      const u = new URL(req.url());
      if (u.pathname === '/api/messages' && u.searchParams.get('peer') === peer) {
        asks.push({ around: u.searchParams.get('around'), refill: u.searchParams.get('refill') });
        held.push(req);
        return;
      }
      if (u.pathname.startsWith('/api/read') && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.peer === peer) {
          reads.push(body);
          return req.respond({status:200, contentType:'application/json', body:'{"ok":true}'});
        }
      }
      return req.continue();
    });
    const waitHeld = async n => {
      for (let i = 0; i < 100 && held.length < n; i++) await pause(50);
      assert.equal(held.length, n, 'bounded requested history: ' + JSON.stringify(asks));
    };
    const respond = (i, floor, anchor, ids) => held[i].respond({
      status:200, contentType:'application/json',
      body:JSON.stringify({ read_inbox:floor, read_inbox_known:true, unread_anchor:anchor, peers:{},
        messages:ids.map(msg_id=>({peer_key:peer,msg_id,sender_key:peer,ts:1700000000,text:'Immutable dummy post '+msg_id,out:false})) })
    });
    async function snapshot() {
      return page.evaluate(key => {
        const d=state.dialogs.find(x=>x.peer.key===key)?.dialog;
        const unread=document.querySelector('#messages .divider.unread');
        let next=unread?.nextElementSibling;
        while(next && !next.matches('.msg[data-id]')) next=next.nextElementSibling;
        return { active:state.active, floor:state.readInbox, known:state.readInboxKnown, dialogFloor:d?.read_inbox,
          badge:document.querySelector('#chatlist .row[data-peer="'+key+'"] .badge')?.textContent,
          focused:document.activeElement?.dataset?.id || null,
          target:state.searchTarget, visit:unreadJumpView?.post,
          divider:next ? Number(next.dataset.id) : null,
          retry:!!document.querySelector('#chat-retry'),
          ids:[...document.querySelectorAll('#messages .msg[data-id]')].map(e=>Number(e.dataset.id)) };
      },peer);
    }
    try {
      await page.goto(base, {waitUntil:'networkidle2'});
      await page.waitForSelector('#chatlist .row[data-peer="user:2"]',{visible:true});
      await page.evaluate(key => {
        const id=Number(key.split(':')[1]);
        const peer={key,id,kind:'channel',title:'Synthetic sparse cursor',broadcast:true};
        state.peers[key]=peer;
        state.dialogs.unshift({peer, dialog:{peer_key:key,read_inbox:500,top_message:801,unread:140,
          order_ts:Math.floor(Date.now()/1000),pinned:false,folder:0}});
        renderDialogs();
      },peer);
      await page.click(row);
      await waitHeld(1);
      assert.deepEqual(asks,[{around:'501',refill:'1'}]);
      if (moved) {
        // The real renderer event envelope used by the normal unread harness.
        await page.evaluate(key=>handleEvent('dialog_meta',{peer_key:key,read_inbox:507,unread:94}),peer);
        const pending=await snapshot();
        assert.equal(pending.floor,507);
        assert.equal(pending.dialogFloor,507);
        assert.equal(pending.badge,'94');
        console.log('PENDING authoritative read event',JSON.stringify(pending));
      }
      await respond(0,500,503,[499,500,503,507,509]);
      await page.waitForFunction(()=>!state.pendingHistory);
      await pause(250);
      const result=await snapshot();
      console.log(moved?'MOVED old refill settled':'POSITIVE unchanged floor',JSON.stringify(result),'requests',JSON.stringify(asks),'reads',JSON.stringify(reads));
      assert.deepEqual(errors,[]);
      assert.deepEqual(reads,[],'passive opening sends no receipt');
      assert.equal(asks.length,1,'no silent latest/retry navigation');
      if (!moved) {
        assert.deepEqual([result.floor,result.dialogFloor,result.focused,result.target,result.visit,result.divider,result.badge],[500,500,'503',503,503,503,'99+']);
        console.log('POSITIVE unchanged floor verified sparse anchor');
        return;
      }
      assert.ok(result.floor>=507 && result.focused!=='503' && result.divider!==503 && result.target!==503,
        'moved floor must not regress or present 503 as unread');
      assert.equal(result.badge,'94','confirmed unread count survives stale reply');
      assert.equal(result.retry,true,'unverified new boundary retains explicit retry');
      await page.click('#chat-retry');
      await waitHeld(2);
      assert.deepEqual(asks[1],{around:'508',refill:'1'},'explicit retry requests the latest confirmed floor+1');
      await respond(1,507,509,[503,507,509,510]);
      await page.waitForFunction(()=>!state.pendingHistory);
      await pause(250);
      const retried=await snapshot();
      console.log('RETRY current boundary',JSON.stringify(retried),'reads',JSON.stringify(reads));
      assert.deepEqual([retried.floor,retried.dialogFloor,retried.focused,retried.target,retried.visit,retried.divider,retried.badge],[507,507,'509',509,509,509,'94']);
      assert.deepEqual(reads,[]);
      assert.deepEqual(errors,[]);
    } finally { await page.close(); }
  }
  try { await scenario(false); await scenario(true); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
