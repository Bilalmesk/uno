// A service line says who did what to whom, or it says nothing useful.
//
// "Someone joined the chat" is the same line for a person who arrived by link,
// one who asked to join and was let in, and one who was added by a third
// person. The action carries those names; the page has to write them. This
// drives ordinary synthetic history through the page in English and Arabic,
// including identity masking, literal punctuation and legacy/call rows.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8901/';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
  for (const lang of ['en', 'ar']) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    const peer = (key, title) => ({ key, kind: 'user', id: Number(key.split(':')[1]), title, bot: false, self: false });
    const peers = {
      'chat:5': { ...peer('chat:5', 'Oujda group'), kind: 'chat' },
      'user:2': peer('user:2', 'Ali'),
      'user:3': peer('user:3', 'Bob'),
      'user:4': peer('user:4', 'Sara'),
      'user:5': peer('user:5', 'Karim'),
      'user:6': peer('user:6', 'DUMMY-$&-{who}'),
      'user:7': peer('user:7', 'DUMMY-{count}'),
      'user:8': peer('user:8', 'DUMMY-اسم'),
      'user:9': peer('user:9', '<img src=x onerror=alert(1)>'),
    };
    const service = (id, sender, media) => ({
      peer_key: 'chat:5', msg_id: id, text: '', out: false, ts: 1700000000 + id,
      sender_key: sender, media_kind: 'service', media_json: JSON.stringify(media),
    });
    const rows = [
      // By link: the actor is the person who arrived.
      service(1, 'user:2', { kind: 'service', name: 'joined', service: { action: 'joined', via: 'link' } }),
      // Added: the actor added three people, and the line names them.
      service(2, 'user:2', {
        kind: 'service', name: 'joined',
        service: { action: 'added', targets: ['user:3', 'user:4', 'user:5'] },
      }),
      // Pinned: the actor, not the message's author.
      service(3, 'user:3', { kind: 'service', name: 'pinned', service: { action: 'pinned', pinned: 99 } }),
      // Cached before the core sent the detail: the old line, not a blank one.
      service(4, 'user:2', { kind: 'service', name: 'joined' }),
      service(5, 'user:6', {kind:'service',name:'joined',service:{action:'joined',via:'link'}}),
      service(6, 'user:6', {kind:'service',name:'joined',service:{action:'added',targets:['user:7','user:3']}}),
      service(7, 'user:2', {kind:'service',name:'joined',service:{action:'added',targets:['user:3','user:999','user:998']}}),
      service(8, 'user:2', {kind:'service',name:'left',service:{action:'removed',targets:['user:2']}}),
      service(9, 'user:8', {kind:'service',name:'joined',service:{action:'added',targets:['user:3']}}),
      service(10,'user:2',{kind:'service',name:'left',service:{action:'removed',targets:['user:999']}}),
      service(11,'user:2',{kind:'service',name:'joined',service:{action:'added',targets:['user:998','user:999','user:999','user:01','user:9223372036854775808']}}),
      service(12,'',{kind:'service',name:'left',service:{action:'removed',targets:['user:3']}}),
      service(13,'user:2',{kind:'service',name:'callended',call_direction:'in',call_reason:'missed'}),
      service(14,'user:2',{kind:'service',name:'joined',service:{action:'added',targets:['user:998','user:3','user:999']}}),
      service(15,'user:9',{kind:'service',name:'joined',service:{action:'joined',via:'request'}}),
    ];
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
      switch (tail.pathname) {
        case '/api/state':
          return answer({ state: 'ready', self: { id: 90, first_name: 'Synthetic owner' }, configured: true });
        case '/api/dialogs':
          return answer({ dialogs: [{ peer: peers['chat:5'], dialog: { peer_key: 'chat:5', unread: 0, read_inbox: 0, top_message: 15 } }] });
        case '/api/messages':
          return answer({ messages: rows, peers, next_before: 0, read_inbox: 0, read_inbox_known: true });
        default:
          return request.continue();
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="chat:5"]', { timeout: 20000 });
    await page.click('#chatlist [data-peer="chat:5"]');
    await page.waitForFunction(() => document.querySelectorAll('#messages .service-line').length >= 15, { timeout: 20000 });

    const read = () => page.evaluate(() => [...document.querySelectorAll('#messages .service-line')].map(el => ({
      text:el.textContent.trim(), dir:el.querySelector('span').dir, names:[...el.querySelectorAll('bdi.service-identity')].map(n=>({text:n.textContent,dir:n.dir,opacity:getComputedStyle(n).opacity})),
      image:!!el.querySelector('img'),call:el.classList.contains('call-line')
    })));
    const before=await read();
    const expected=lang==='en' ? [
      'Ali joined by link','Ali added Bob and 2 others','Bob pinned a message','Someone joined the chat.',
      'DUMMY-$&-{who} joined by link','DUMMY-$&-{who} added DUMMY-{count} and one other',
      'Ali added Bob and 2 others','Ali left the chat','DUMMY-اسم added Bob','Ali removed someone',
      'Ali added 2 people','Bob left or was removed','You missed a call','Ali added Bob and 2 others','<img src=x onerror=alert(1)> joined by request'
    ] : [
      'Ali انضم عبر رابط الدعوة','Ali أضاف Bob وشخصين آخرين','Bob ثبّت رسالة','انضم أحدهم إلى المحادثة.',
      'DUMMY-$&-{who} انضم عبر رابط الدعوة','DUMMY-$&-{who} أضاف DUMMY-{count} وشخص آخر',
      'Ali أضاف Bob وشخصين آخرين','Ali غادر المحادثة','DUMMY-اسم أضاف Bob','Ali أزال شخصًا ما',
      'Ali أضاف شخصين','Bob غادر أو أُزيل','فاتتك مكالمة','Ali أضاف Bob وشخصين آخرين','<img src=x onerror=alert(1)> انضم بعد طلب الانضمام'
    ];
    console.log(lang,'actual service rows',JSON.stringify(before));
    assert.equal(before.length,15);
    for (let i=0;i<expected.length;i++) if(expected[i]!==null) assert.equal(before[i].text,expected[i],lang+' sentence '+(i+1));
    assert.equal(before[12].call,true);
    assert.equal(before[12].names.length,0);
    assert.equal(before[14].image,false);
    assert.equal(before[8].dir,lang==='ar'?'rtl':'ltr');
    assert.deepEqual(before[8].names.map(n=>[n.text,n.dir]),[['DUMMY-اسم','auto'],['Bob','auto']]);
    assert.equal(before[0].names.length,1);
    assert.equal(before[1].names.length,2);
    const names=(rows)=>rows.flatMap(r=>r.names);
    const assertMask=(rows,opacity)=>{assert.ok(names(rows).length>=16); assert.ok(names(rows).every(n=>n.opacity===opacity),lang+' streamer mask '+opacity);};
    assertMask(before,'1');
    await page.evaluate(()=>window.__unoToggleStreamer());
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-streamer'));
    assertMask(await read(),'0');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('#chatlist [data-peer="chat:5"]',{timeout:20000});
    await page.click('#chatlist [data-peer="chat:5"]');
    await page.waitForFunction(()=>document.querySelectorAll('#messages .service-line').length>=15);
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-streamer'));
    assertMask(await read(),'0');
    await page.evaluate(()=>window.__unoToggleStreamer());
    assertMask(await read(),'1');
    assert.deepEqual((await read()).map(r=>r.text),before.map(r=>r.text));
    assert.deepEqual(errors,[]);
    console.log(lang,'SERVICE_SENTENCES PASS literal names, scope/count, streamer toggle/reload, legacy/call');
  } finally { await context.close(); }
  }
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exit(1)});
