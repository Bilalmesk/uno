// A forwarded message says where it came from, on its own line above the text,
// and a message that was not forwarded says nothing. The header is attribution,
// not content: it must not be part of the text, a link, or the sender's name.
//
//   node test/ui/forwarded.js
//
// Self-contained like gallery-nav.js: it serves web/static itself, so the rows
// below measure the markup the app actually draws from the payload it was given.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: 'online', status_at: NOW };
const channel = { key: 'channel:77', kind: 'channel', id: 77, access_hash: 0, title: 'Oujda News',
  username: 'oujdanews', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW };
const author = { key: 'user:88', kind: 'user', id: 88, access_hash: 0, title: 'Sara Amrani',
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: 'last seen recently' };

const message = (id, text, extra = {}) => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 400 + id, text,
  media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  ...extra,
});

// Keep ordinary messages and all four kinds of forward side by side.
const FROM_CHANNEL = message(900, 'The port reopens on Monday.', { forward_key: 'channel:77', forward_name: 'Oujda News' });
const FROM_PERSON = message(901, 'Look at this.', { forward_key: 'user:88', forward_name: 'Sara Amrani' });
const PLAIN = message(902, 'No header here.', {});
const WITHHELD = message(903, 'Private source.', { forwarded: true });
// A name-only attribution, which is what a private forward from a hidden author
// looks like: literal text, not a key that could be looked up.
const NAME_ONLY = message(904, 'Quoted from a private chat.', { forward_name: 'A friend' });

const MESSAGES = [FROM_CHANNEL, FROM_PERSON, PLAIN, WITHHELD, NAME_ONLY];
const DIALOGS = [{ peer, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 904,
  read_outbox: 904, read_inbox: 904, folder: 0, order_ts: MESSAGES[0].ts }, last: MESSAGES[0] }];

function serve() {
  const json = (res, obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  return http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
      self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: MESSAGES,
      peers: { 'user:1': peer, 'channel:77': channel, 'user:88': author }, read_outbox: 999, read_inbox: 999 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 } });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg[data-id="900"]');
    await sleep(700);

    const header = (id) => page.evaluate((wanted) => {
      const row = document.querySelector(`#messages .msg[data-id="${wanted}"]`);
      if (!row) return { missing: true };
      const origin = row.querySelector('.forward-origin');
      const body = row.querySelector('.body');
      const bubble = row.querySelector('.bubble');
      return {
        header: origin ? origin.textContent.trim() : null,
        hasHeader: !!origin,
        name: origin ? (origin.querySelector('bdi')?.textContent.trim() || '') : '',
        inBody: origin && body ? body.contains(origin) : false,
        inSender: origin && row.querySelector('.sender') ? row.querySelector('.sender').contains(origin) : false,
        links: origin ? origin.querySelectorAll('a').length : 0,
        bodyText: body ? body.textContent.trim() : '',
        // The header sits above the text inside the bubble, not after it.
        above: origin && body ? (origin.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : false,
        bubbleText: bubble ? bubble.textContent : '',
      };
    }, id);

    const channelRow = await header(900);
    check('a forwarded post says where it came from',
      channelRow.hasHeader && channelRow.header === 'Forwarded from Oujda News', JSON.stringify(channelRow));
    check('the source is its own line, not part of the message text',
      channelRow.inBody === false && channelRow.bodyText === 'The port reopens on Monday.' && channelRow.above === true,
      JSON.stringify(channelRow));
    check('the source is not a link or the sender name',
      channelRow.links === 0 && channelRow.inSender === false, JSON.stringify(channelRow));

    const personRow = await header(901);
    check('a forward from a person names that person',
      personRow.hasHeader && personRow.name === 'Sara Amrani' && personRow.inBody === false, JSON.stringify(personRow));

    const plainRow = await header(902);
    check('a message that was not forwarded has no header at all',
      plainRow.hasHeader === false && plainRow.bodyText === 'No header here.', JSON.stringify(plainRow));

    const withheld = await header(903);
    check('a withheld source gets a bare header without a name or link',
      withheld.header === 'Forwarded message' && !withheld.name && withheld.links === 0 &&
      withheld.above && withheld.bodyText === 'Private source.', JSON.stringify(withheld));

    const nameOnly = await header(904);
    check('a name-only source shows that name and nothing that looks like a lookup',
      nameOnly.hasHeader === true && nameOnly.header === 'Forwarded from A friend' && nameOnly.links === 0,
      JSON.stringify(nameOnly));

    // Arabic: the header is translated with the rest of the interface.
    const arabic = await page.evaluate(() => {
      LANG = 'ar';
      applyLocale();
      renderMessages();
      const row = document.querySelector('#messages .msg[data-id="900"]');
      const origin = row ? row.querySelector('.forward-origin') : null;
      const bare = document.querySelector('#messages .msg[data-id="903"] .forward-origin');
      return { bare: bare?.textContent.trim(), header: origin ? origin.textContent.trim() : null, dir: document.documentElement.dir };
    });
    await page.evaluate(() => { LANG = 'en'; applyLocale(); renderMessages(); });
    check('the header is translated and follows the page direction',
      arabic.dir === 'rtl' && arabic.bare === 'رسالة مُعاد توجيهها' && arabic.header === 'أُعيد التوجيه من Oujda News', JSON.stringify(arabic));

    check('no page errors', errors.length === 0, JSON.stringify(errors));
  } catch (err) {
    check('the run reached its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    server.close();
  }
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
