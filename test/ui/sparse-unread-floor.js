const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const target = process.argv[2] || 'http://127.0.0.1:8945/';
const pause = ms => new Promise(r => setTimeout(r, ms));

// The sparse anchor is a live proof of a gap from the requested bound, not
// authority to move the reader's confirmed cursor backwards. Hold real HTTP
// and deliver the production dialog event between the click and the reply.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', defaultViewport: {width: 1100, height: 760},
    args: ['--no-sandbox', '--disable-gpu']
  });
  let sequence = 814;
  async function scenario(lang, spec) {
    const page = await browser.newPage();
    const peer = 'channel:' + sequence++;
    const held = [], asks = [], reads = [], errors = [];
    const rowSelector = '#chatlist .row[data-peer="' + peer + '"]';
    page.on('pageerror', e => errors.push(e.message));
    await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
    await page.setRequestInterception(true);
    page.on('request', req => {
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
    const respond = (i, floor, anchor, ids, known = true) => held[i].respond({
      status:200, contentType:'application/json',
      body:JSON.stringify({ read_inbox:floor, read_inbox_known:known, unread_anchor:anchor, peers:{},
        messages:ids.map(msg_id=>({peer_key:peer,msg_id,sender_key:peer,ts:1700000000,text:'Dummy post '+msg_id,out:false})) })
    });
    async function snapshot() {
      return page.evaluate(key => {
        const d=state.dialogs.find(x=>x.peer.key===key)?.dialog;
        const unread=document.querySelector('#messages .divider.unread');
        let next=unread?.nextElementSibling;
        while(next && !next.matches('.msg[data-id]')) next=next.nextElementSibling;
        return { active:state.active, floor:state.readInbox, known:state.readInboxKnown, dialogFloor:d?.read_inbox,
          count:d?.unread, badge:document.querySelector('#chatlist .row[data-peer="'+key+'"] .badge')?.textContent,
          focused:document.activeElement?.dataset?.id || null,
          target:state.searchTarget, visit:unreadJumpView?.post,
          divider:next ? Number(next.dataset.id) : null, retry:!!document.querySelector('#chat-retry'),
          ids:[...document.querySelectorAll('#messages .msg[data-id]')].map(e=>Number(e.dataset.id)) };
      },peer);
    }
    try {
      await page.goto(target, {waitUntil:'networkidle2'});
      await page.waitForSelector('#chatlist .row[data-peer="user:2"]',{visible:true});
      assert.equal(await page.evaluate(()=>document.documentElement.lang),lang);
      const initialFloor=spec.initialFloor ?? 500;
      await page.evaluate((key, floor) => {
        const id=Number(key.split(':')[1]);
        const peer={key,id,kind:'channel',title:'Synthetic sparse cursor',broadcast:true};
        state.peers[key]=peer;
        state.dialogs.unshift({peer, dialog:{peer_key:key,read_inbox:floor,top_message:801,unread:140,
          order_ts:Math.floor(Date.now()/1000),pinned:false,folder:0}});
        renderDialogs();
      },peer,initialFloor);
      await page.click(rowSelector);
      await waitHeld(1);
      assert.deepEqual(asks,[{around:String(initialFloor+1),refill:'1'}]);
      if (spec.move) {
        await page.evaluate(key=>handleEvent('dialog_meta',{peer_key:key,read_inbox:507,unread:94}),peer);
        const pending=await snapshot();
        assert.deepEqual([pending.floor,pending.dialogFloor,pending.count],[507,507,94]);
      }
      const before=await snapshot();
      if (spec.retire) {
        await page.click('#chatlist .row[data-peer="user:2"]');
        await page.waitForFunction(()=>state.active==='user:2' && !state.pendingHistory);
      }
      await respond(0,spec.replyFloor,spec.anchor,spec.ids,spec.known);
      await page.waitForFunction(()=>!state.pendingHistory);
      await pause(180);
      const result=await snapshot();
      console.log(lang,spec.name,JSON.stringify(result),'requests',JSON.stringify(asks),'reads',JSON.stringify(reads));
      assert.deepEqual(errors,[]);
      assert.deepEqual(reads,[],'passive opening sends no receipt');
      assert.equal(asks.length,1,'no silent latest/retry navigation');
      if (spec.retire) {
        assert.equal(result.active,'user:2','old channel reply cannot reopen retired visit');
        return;
      }
      assert.equal(result.active,peer);
      assert.equal(result.floor,spec.floor,'confirmed read floor is never replaced by retired or unknown history');
      assert.equal(result.known,spec.floorKnown ?? true,'confirmed zero differs from unknown zero');
      assert.equal(result.dialogFloor,spec.floor,'explicit retry uses the latest confirmed dialog cursor');
      assert.equal(result.count,before.count,'history reply cannot invent an unread count');
      assert.equal(result.badge,before.badge,'confirmed unread badge survives history response');
      if (!spec.retry) {
        const intended=spec.landing;
        assert.deepEqual([result.focused,result.target,result.visit,result.divider,result.retry],
          [String(intended),intended,intended,spec.floorKnown===false?null:intended,false],
          'still-current verified landing owns focus and its divider');
        return;
      }
      assert.deepEqual([result.focused,result.target,result.visit,result.divider,result.retry,result.ids],
        [null,initialFloor+1,initialFloor+1,null,true,[]],
        'moved floor must not present the old anchor as unread; use explicit retry');
      await page.click('#chat-retry');
      await waitHeld(2);
      assert.deepEqual(asks[1],{around:String(spec.floor+1),refill:'1'},
        'reader retry requests current confirmed floor+1');
      // A distinct verified new anchor, and real context on both sides.
      await respond(1,spec.floor,spec.floor+2,[spec.floor,spec.floor+2,spec.floor+3]);
      await page.waitForFunction(()=>!state.pendingHistory);
      await pause(180);
      const retried=await snapshot(), expected=spec.floor+2;
      console.log(lang,spec.name,'explicit retry',JSON.stringify(retried),'reads',JSON.stringify(reads));
      assert.deepEqual([retried.floor,retried.dialogFloor,retried.focused,retried.target,retried.visit,retried.divider],
        [spec.floor,spec.floor,String(expected),expected,expected,expected]);
      assert.equal(retried.count,before.count);
      assert.equal(retried.badge,before.badge);
      assert.equal(asks.length,2);
      assert.deepEqual(reads,[]);
      assert.deepEqual(errors,[]);
    } finally { await page.close(); }
  }

  const cases=[
    {name:'unchanged sparse anchor',replyFloor:500,anchor:503,ids:[499,500,503,507,509],floor:500,landing:503},
    {name:'held sparse old reply',move:true,replyFloor:500,anchor:503,ids:[499,500,503,507,509],floor:507,retry:true},
    {name:'newer reply floor surpasses sparse anchor',replyFloor:507,anchor:503,ids:[499,500,503,507,509],floor:507,retry:true},
    {name:'held exact old reply',move:true,replyFloor:500,anchor:501,ids:[499,500,501,507,509],floor:507,retry:true},
    {name:'advanced event still inside verified gap',move:true,replyFloor:500,anchor:509,ids:[499,500,509,510],floor:507,landing:509},
    {name:'advanced reply floor still inside verified gap',replyFloor:507,anchor:509,ids:[499,500,509,510],floor:507,landing:509},
    {name:'contradictory sparse proof',move:true,replyFloor:500,anchor:509,ids:[499,500,503,509,510],floor:507,retry:true},
    {name:'unknown positive reply cannot advance',replyFloor:507,known:false,anchor:503,ids:[499,500,503,509],floor:500,landing:503},
    {name:'explicit unknown zero is not known',initialFloor:0,replyFloor:0,known:false,anchor:1,ids:[1,2,3],floor:0,floorKnown:false,landing:1},
    {name:'explicit known zero is distinct',initialFloor:0,replyFloor:0,anchor:1,ids:[1,2,3],floor:0,landing:1},
    {name:'late reply after leaving chat',retire:true,replyFloor:507,anchor:509,ids:[499,500,509,510]},
  ];
  try {
    for (const lang of ['en','ar']) for (const spec of cases) await scenario(lang,spec);
    console.log('PASS sparse unread: 22 EN/AR scenarios, including authoritative moved floor, retry and retired visit');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
