// A chat list answers Page Up and Page Down with a screenful, not a row. Before
// this change a long list moved one row per key, so reaching the end of forty
// chats meant forty presses.
//
//   node test/ui/chat-list-paging.js
//
// Self-contained like chat-hover-preview.js: it serves web/static itself, so no
// Python stub and no fixed port. The fixture is long enough that the list really
// scrolls, because a page key on a list that fits is indistinguishable from End.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title) => ({
  key, kind: 'user', id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
});

const PEERS = Array.from({ length: 40 }, (_, i) => peer(`user:${i + 1}`, `Chat ${String(i + 1).padStart(2, '0')}`));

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

    const state = () => page.evaluate(() => {
      const list = document.querySelector('#chatlist');
      const rows = Array.from(document.querySelectorAll('#chatlist .row[data-peer]'));
      const focused = document.activeElement?.classList?.contains('row') ? document.activeElement.dataset.peer : null;
      const box = list.getBoundingClientRect();
      const active = document.activeElement?.getBoundingClientRect?.();
      return {
        focused,
        index: rows.findIndex((r) => r.dataset.peer === focused),
        scrollTop: Math.round(list.scrollTop),
        rowHeight: Math.round(rows[0].getBoundingClientRect().height),
        perScreen: Math.floor(box.height / rows[0].getBoundingClientRect().height),
        inView: !!active && active.top >= box.top - 1 && active.bottom <= box.bottom + 1,
        rows: rows.length,
      };
    });

    await page.evaluate(() => { const l = document.querySelector('#chatlist'); l.scrollTop = 0; l.querySelector('.row[data-peer]').focus(); });
    const first = await state();
    // Forty chats, plus the Saved Messages row the list draws before that chat
    // exists (#418). It has no Telegram order of its own, so it is drawn at the
    // top, above the chats that do: the forty are still the last forty rows.
    check('the list is long enough to page', first.rows === 41 && first.perScreen >= 3, JSON.stringify(first));

    await page.keyboard.press('PageDown');
    await sleep(250);
    const paged = await state();
    check('Page Down moves a screenful, not a row',
      paged.index > 1 && paged.index >= first.perScreen - 1, JSON.stringify(paged));
    check('the row Page Down lands on is on screen', paged.inView, JSON.stringify(paged));

    // A second page down leaves the first screen, so the list itself has to move.
    await page.keyboard.press('PageDown');
    await sleep(250);
    const pagedTwice = await state();
    check('a second Page Down scrolls the list to keep the row on screen',
      pagedTwice.index > paged.index && pagedTwice.scrollTop > 0 && pagedTwice.inView, JSON.stringify(pagedTwice));
    await page.keyboard.press('PageUp');
    await sleep(250);
    await page.keyboard.press('PageUp');
    await sleep(250);
    const back = await state();
    check('Page Up comes back the same distance',
      back.index === 0 && back.scrollTop === 0, JSON.stringify(back));

    // The promised overlap, measured rather than assumed: the step is one row
    // short of a screen, so the row the reader was looking at is still there.
    // Asserted at two heights, because a constant step would pass at one.
    const measure = () => page.evaluate(() => {
      const list = document.querySelector('#chatlist');
      const row = list.querySelector('.row[data-peer]');
      return {
        clientHeight: list.clientHeight,
        rowHeight: row.getBoundingClientRect().height,
        expected: Math.max(1, Math.floor(list.clientHeight / row.getBoundingClientRect().height) - 1),
      };
    });

    for (const height of [900, 520]) {
      await page.setViewport({ width: 1200, height });
      await sleep(300);
      await page.evaluate(() => { const l = document.querySelector('#chatlist'); l.scrollTop = 0; l.querySelector('.row[data-peer]').focus(); });
      const dims = await measure();
      await page.keyboard.press('PageDown');
      await sleep(250);
      const at = await state();
      check(`Page Down at ${height}px moves exactly one row short of a screen`,
        at.index === dims.expected, JSON.stringify({ height, dims, index: at.index }));
      check(`Page Down at ${height}px keeps the row it lands on visible`, at.inView, JSON.stringify({ height, index: at.index, scrollTop: at.scrollTop }));
    }
    await page.setViewport({ width: 1200, height: 900 });
    await sleep(300);

    // Paging must not open anything: the reader is moving through the list, not
    // choosing a chat.
    const hashBefore = await page.evaluate(() => location.hash);
    await page.evaluate(() => { const l = document.querySelector('#chatlist'); l.scrollTop = 0; l.querySelector('.row[data-peer]').focus(); });
    await page.keyboard.press('PageDown');
    await sleep(250);
    check('paging does not open a chat', (await page.evaluate(() => location.hash)) === hashBefore,
      JSON.stringify({ before: hashBefore, after: await page.evaluate(() => location.hash) }));

    // The composer keeps its own Page Down.
    const composer = await page.$('textarea, [contenteditable="true"]');
    if (composer) {
      await composer.click();
      const before = await page.evaluate(() => Math.round(document.querySelector('#chatlist').scrollTop));
      await page.keyboard.press('PageDown');
      await sleep(250);
      const after = await page.evaluate(() => ({
        row: document.activeElement?.classList?.contains('row') ? document.activeElement.dataset.peer : null,
        scrollTop: Math.round(document.querySelector('#chatlist').scrollTop),
      }));
      check('Page Down in the composer leaves the chat list alone',
        after.row === null && after.scrollTop === before, JSON.stringify({ before, after }));
    }

    // A page key near the end stops at the last row rather than running past it.
    await page.evaluate(() => { document.querySelector('#chatlist .row[data-peer="user:39"]').focus(); });
    await sleep(150);
    await page.keyboard.press('PageDown');
    await sleep(250);
    const end = await state();
    check('Page Down at the end stops on the last row',
      end.index === 40 && end.focused === 'user:40', JSON.stringify(end));

    // One row at a time is still one row at a time.
    await page.keyboard.press('ArrowUp');
    await sleep(200);
    const single = await state();
    check('the arrow keys still move one row', single.index === 39, JSON.stringify(single));

    // Home and End still go to the ends.
    await page.keyboard.press('Home');
    await sleep(200);
    check('Home still reaches the first row', (await state()).index === 0);
    await page.keyboard.press('End');
    await sleep(200);
    check('End still reaches the last row', (await state()).index === 40);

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
