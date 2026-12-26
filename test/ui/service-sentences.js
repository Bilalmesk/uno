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
    ];
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
      switch (tail.pathname) {
        case '/api/state':
          return answer({ state: 'ready', self: { id: 90, first_name: 'Synthetic owner' }, configured: true });
        case '/api/dialogs':
          return answer({ dialogs: [{ peer: peers['chat:5'], dialog: { peer_key: 'chat:5', unread: 0, read_inbox: 0, top_message: 4 } }] });
        case '/api/messages':
          return answer({ messages: rows, peers, next_before: 0, read_inbox: 0, read_inbox_known: true });
        default:
          return request.continue();
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="chat:5"]', { timeout: 20000 });
    await page.click('#chatlist [data-peer="chat:5"]');
    await page.waitForFunction(() => document.querySelectorAll('#messages .service-line').length >= 4, { timeout: 20000 });

    const lines = await page.evaluate(() => [...document.querySelectorAll('#messages .service-line')]
      .map((el) => el.textContent.trim()));
    assert.deepEqual(lines, [
      'Ali joined by link',
      'Ali added Bob and 2 others',
      'Bob pinned a message',
      'Someone joined the chat.',
    ], `service lines read: ${JSON.stringify(lines)}`);
    assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
    console.log('Service lines name the people the action names, and keep the old line when it names nobody.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
