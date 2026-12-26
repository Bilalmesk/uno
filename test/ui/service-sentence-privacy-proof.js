// A service line says who did what to whom, or it says nothing useful.
//
// "Someone joined the chat" is the same line for a person who arrived by link,
// one who asked to join and was let in, and one who was added by a third
// person. The action carries those names; the page has to write them. This
// drives four rows through the page - joined by link, added with others,
// pinned, and one row cached before the core sent the detail - and reads the
// sentence that comes out.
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
  const page = await browser.newPage();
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
      'user:6': peer('user:6', 'DUMMY-'user:5': peer('user:5', 'Karim'),-{who}'),
      'user:7': peer('user:7', 'DUMMY-{count}'),
      'user:8': peer('user:8', 'DUMMY-اسم'),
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
    ];
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
      switch (tail.pathname) {
        case '/api/state':
          return answer({ state: 'ready', self: { id: 90, first_name: 'Synthetic owner' }, configured: true });
        case '/api/dialogs':
          return answer({ dialogs: [{ peer: peers['chat:5'], dialog: { peer_key: 'chat:5', unread: 0, read_inbox: 0, top_message: 10 } }] });
        case '/api/messages':
          return answer({ messages: rows, peers, next_before: 0, read_inbox: 0, read_inbox_known: true });
        default:
          return request.continue();
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="chat:5"]', { timeout: 20000 });
    await page.click('#chatlist [data-peer="chat:5"]');
    await page.waitForFunction(() => document.querySelectorAll('#messages .service-line').length >= 10, { timeout: 20000 });

    const lines = await page.evaluate(() => [...document.querySelectorAll('#messages .service-line')]
      .map((el) => el.textContent.trim()));
    const filters = () => page.evaluate(() => [...document.querySelectorAll('#messages .service-line span')].map(el => {
      const chain=[]; for(let x=el;x;x=x.parentElement) chain.push(getComputedStyle(x).filter);
      const rect=el.getBoundingClientRect(); return {text:el.textContent,filter:chain.filter(x=>x!=='none'),visible:rect.width>0&&rect.height>0,isolates:el.querySelectorAll('bdi').length};
    }));
    const before=await filters();
    await page.evaluate(() => window.__unoToggleStreamer());
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-streamer'));
    const masked=await filters();
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('#chatlist [data-peer="chat:5"]',{timeout:20000});
    await page.click('#chatlist [data-peer="chat:5"]');
    await page.waitForFunction(()=>document.querySelectorAll('#messages .service-line').length>=10);
    await page.waitForFunction(()=>document.documentElement.hasAttribute('data-streamer'));
    const repainted=await filters();
    const positive = await page.evaluate(()=>getComputedStyle(document.querySelector('#chat-head h3') || document.querySelector('.chat-head-text h3')).filter);
    console.log('SERVICE_LINES', JSON.stringify(lines));
    console.log('SERVICE_FILTERS_OFF',JSON.stringify(before));
    console.log('SERVICE_FILTERS_ON',JSON.stringify(masked));
    console.log('SERVICE_FILTERS_REPAINT',JSON.stringify(repainted));
    console.log('CONTROL_HEADER_FILTER',positive);
    assert.equal(lines.length,10);
    assert.equal(before[0].visible,true);
    assert.match(positive,/blur/);
    assert.equal(masked[0].filter.length,0);
    assert.equal(repainted[0].filter.length,0);
    assert.notEqual(lines[4],'DUMMY-$&-{who} joined by link');
    assert.notEqual(lines[5],'DUMMY-$&-{who} added DUMMY-{count} and 1 others');
    assert.equal(lines[6],'Ali added Bob');
    assert.equal(lines[7],'Ali removed Ali');
    assert.equal(lines[9],'Someone left the chat.');
    assert.deepEqual(errors,[]);
    console.log('CONFIRMED exact dummy identity paint and service sentence corruption.');
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exit(1)});
