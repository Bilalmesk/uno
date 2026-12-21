// A desktop chat list answers the keyboard: type the first letters of a name and
// the list moves to that chat, without reaching for the search box. Before this
// change the list moved only with the arrow keys, so a hundred chats meant a
// hundred presses.
//
//   node test/ui/chat-typeahead.js
//
// Self-contained like chat-hover-preview.js: it serves web/static itself, so no
// Python stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title, kind, extra = {}) => ({
  key, kind, id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW, ...extra,
});

// Ordered newest first, which is the order the list paints. Forty chats, because
// a five-chat list never scrolls and the reveal is part of what type-ahead has to
// do: the named ones come first, and "Xavier Last" sits at the bottom so reaching
// it proves the list moved.
const PEERS = [
  peer('user:1', 'Karim El Yaagoubi', 'user'),
  peer('user:2', 'Hamza Amrani', 'user'),
  peer('user:3', 'Hicham Bennani', 'user'),
  peer('user:4', 'École des Beaux-Arts', 'chat', { group: true }),
  peer('user:5', 'Zineb Alaoui', 'user'),
  ...Array.from({ length: 34 }, (_, i) => peer(`user:${100 + i}`, `Filler chat ${String(i + 1).padStart(2, '0')}`, 'user')),
  peer('user:6', 'Xavier Last', 'user'),
];

const LAST = {};
PEERS.forEach((p, i) => {
  LAST[p.key] = {
    peer_key: p.key, msg_id: 900 + i, sender_key: p.key, ts: NOW - i * 10,
    text: `message from ${p.title}`, media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  };
});

const DIALOGS = PEERS.map((p) => ({
  peer: p,
  dialog: {
    peer_key: p.key, pinned: false, unread: 0, top_message: LAST[p.key].msg_id,
    read_outbox: LAST[p.key].msg_id, read_inbox: LAST[p.key].msg_id,
    folder: 0, order_ts: LAST[p.key].ts,
  },
  last: LAST[p.key],
}));

function serve() {
  const json = (res, obj) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || 'user:1';
      return json(res, { messages: [LAST[key]], peers: { [key]: PEERS.find((x) => x.key === key) }, read_outbox: 999, read_inbox: 999 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer]');
    await sleep(600);

    const focused = () => page.evaluate(() => {
      const el = document.activeElement;
      if (!el || !el.classList.contains('row')) return null;
      return { peer: el.dataset.peer, name: el.querySelector('.row-name')?.textContent?.trim() || '' };
    });
    const names = await page.evaluate(() => Array.from(document.querySelectorAll('#chatlist .row-name')).map((n) => n.textContent.trim()));
    // Forty chats, plus the Saved Messages row drawn above them (#418).
    check('the list paints every chat in the fixture', names.length === 41, JSON.stringify(names.length));

    // Focus the first row, the way a keyboard user arrives.
    await page.evaluate(() => document.querySelector('#chatlist .row[data-peer]').focus());
    const first = await focused();
    check('the first row takes focus', first && first.name === names[0], JSON.stringify(first));

    // One letter jumps to the first name that starts with it.
    await page.keyboard.press('h');
    await sleep(200);
    const afterH = await focused();
    check('typing "h" jumps to the first chat starting with h',
      afterH && afterH.name === 'Hamza Amrani', JSON.stringify(afterH));

    // The same letter again walks to the next one rather than staying put.
    await page.keyboard.press('h');
    await sleep(200);
    const afterHH = await focused();
    check('typing "h" again walks to the next chat starting with h',
      afterHH && afterHH.name === 'Hicham Bennani', JSON.stringify(afterHH));

    // Letters accumulate: a pause starts over, so "hi" from the top finds Hicham.
    await sleep(1200);
    await page.evaluate(() => document.querySelector('#chatlist .row[data-peer]').focus());
    await page.keyboard.type('hi', { delay: 40 });
    await sleep(200);
    const afterHi = await focused();
    check('typing "hi" narrows to the chat those two letters name',
      afterHi && afterHi.name === 'Hicham Bennani', JSON.stringify(afterHi));

    // Accents do not get in the way: "e" reaches École.
    await sleep(1200);
    await page.evaluate(() => document.querySelector('#chatlist .row[data-peer]').focus());
    await page.keyboard.press('e');
    await sleep(200);
    const afterE = await focused();
    check('typing "e" reaches a name that starts with É',
      afterE && afterE.name === 'École des Beaux-Arts', JSON.stringify(afterE));

    // A capital works the same as a lower-case letter.
    await sleep(1200);
    await page.evaluate(() => document.querySelector('#chatlist .row[data-peer]').focus());
    await page.keyboard.press('Z');
    await sleep(200);
    const afterZ = await focused();
    check('a capital letter finds the name too',
      afterZ && afterZ.name === 'Zineb Alaoui', JSON.stringify(afterZ));

    // Nothing matches: the list stays where it was instead of jumping to the top.
    await sleep(1200);
    const beforeMiss = await focused();
    await page.keyboard.press('q');
    await sleep(200);
    const afterMiss = await focused();
    check('a letter nothing starts with leaves the focus alone',
      afterMiss && beforeMiss && afterMiss.peer === beforeMiss.peer, JSON.stringify({ before: beforeMiss, after: afterMiss }));

    // The arrow keys still work beside the type-ahead branch.
    await page.keyboard.press('ArrowUp');
    await sleep(200);
    const afterUp = await focused();
    check('the arrow keys still move the list', afterUp && afterUp.peer !== afterMiss.peer, JSON.stringify(afterUp));

    // A long list: the match has to be scrolled into view, and it must stay a
    // row rather than opening the chat.
    await sleep(1200);
    const openedBefore = await page.evaluate(() => location.hash);
    await page.evaluate(() => {
      const list = document.querySelector('#chatlist');
      list.scrollTop = 0;
      document.querySelector('#chatlist .row[data-peer]').focus();
    });
    await page.keyboard.press('x');
    await sleep(300);
    const revealed = await page.evaluate(() => {
      const list = document.querySelector('#chatlist');
      const row = document.activeElement;
      const lb = list.getBoundingClientRect();
      const rb = row.getBoundingClientRect();
      return {
        name: row.querySelector?.('.row-name')?.textContent?.trim() || '',
        scrollTop: Math.round(list.scrollTop),
        inside: rb.top >= lb.top - 1 && rb.bottom <= lb.bottom + 1,
        hash: location.hash,
      };
    });
    check('type-ahead on a long list brings the match into view',
      revealed.name === 'Xavier Last' && revealed.scrollTop > 0 && revealed.inside, JSON.stringify(revealed));
    check('reaching the match does not open the chat',
      revealed.hash === openedBefore, JSON.stringify({ before: openedBefore, after: revealed.hash }));

    // Typing in the composer is a message, not a jump.
    await sleep(1200);
    const composer = await page.$('textarea, [contenteditable="true"]');
    check('the composer exists to type into', !!composer);
    if (composer) {
      await composer.click();
      await page.keyboard.type('hello', { delay: 30 });
      const inComposer = await page.evaluate(() => ({
        focusedRow: document.activeElement?.classList?.contains('row') ? document.activeElement.dataset.peer : null,
        text: document.activeElement?.value ?? '',
      }));
      check('typing in the composer leaves the chat list alone',
        inComposer.focusedRow === null && inComposer.text === 'hello', JSON.stringify(inComposer));
    }

    // An IME composition is someone building a character, not choosing a chat.
    await sleep(1200);
    await page.evaluate(() => {
      document.querySelector('#chatlist .row[data-peer="user:5"]').focus();
      const row = document.activeElement;
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', isComposing: true, bubbles: true }));
    });
    await sleep(200);
    const composing = await focused();
    check('a composing key does not move the list',
      composing && composing.peer === 'user:5', JSON.stringify(composing));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length) process.exitCode = 1;
  }
})();
