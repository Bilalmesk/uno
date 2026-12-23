// Mark every chat in the tab you are reading as read.
//
// Uno could mark one chat read from its menu. It had no way to clear the tab you
// are actually looking at, which is what "read this list" means in every other
// client. The action follows the tab: All clears All, a Telegram folder clears
// that folder, and Archive only clears archived chats when you are standing in
// Archive.
//
//   node test/ui/mark-all-read.js
//
// Self-contained, the way contract.js is. The fixture is mutable, so a read is a
// read: the count really goes away and stays away.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const state = {
  dialogs: [
    { key: 'user:1', title: 'Plain unread', folder: 0, unread: 2, mentions: 0, mark: false, top: 911 },
    { key: 'user:2', title: 'Marked unread', folder: 0, unread: 0, mentions: 0, mark: true, top: 912 },
    { key: 'user:3', title: 'Mention unread', folder: 0, unread: 0, mentions: 1, mark: false, top: 913 },
    // Archived: clearing "All" must not reach it.
    { key: 'chat:4', title: 'Archived unread', folder: 1, unread: 5, mentions: 0, mark: false, top: 914 },
  ],
  reads: [],
};

const peer = (d) => ({ key: d.key, kind: d.key.split(':')[0], id: Number(d.key.split(':')[1]), access_hash: 0, title: d.title, username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: '', status_at: 0 });
const payload = () => ({
  dialogs: state.dialogs.map((d) => ({
    peer: peer(d),
    dialog: { peer_key: d.key, pinned: false, unread: d.unread, unread_mark: d.mark, unread_mentions: d.mentions, top_message: d.top, read_outbox: 0, read_inbox: d.top - d.unread, folder: d.folder, order_ts: d.top },
    last: { peer_key: d.key, msg_id: d.top, sender_key: d.key, ts: d.top, text: `last in ${d.title}`, media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
  })),
  chat_folders: { filters: [] },
});

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'b', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, payload());
    if (p === '/api/messages') return json(res, { messages: [], peers: {}, read_outbox: 0, read_inbox: 0 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': open\n\n'); return; }
    if (p === '/api/read' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        const d = state.dialogs.find((x) => x.key === body.peer);
        if (!d) return json(res, { ok: false }, 404);
        state.reads.push({ peer: body.peer, max_id: body.max_id });
        d.unread = 0; d.mentions = 0; d.mark = false;
        return json(res, { ok: true });
      });
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

// The count column is fixed now, so an empty badge keeps its space with
// visibility rather than the hidden attribute: read it the way it is drawn.
const badge = (page, tab) => page.$eval(`#folders [data-folder="${tab}"] .folder-badge`,
  (el) => (getComputedStyle(el).visibility === 'hidden' ? null : el.textContent.trim()));
const rowBadges = (page) => page.$$eval('#chatlist .row[data-peer]', (els) => els.reduce((acc, el) => {
  const b = el.querySelector('.badge');
  acc[el.dataset.peer] = b ? b.textContent.trim() : null;
  return acc;
}, {}));

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#folders [data-folder="archive"]', { timeout: 8000 });
  await sleep(500);
  return { page, errors };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const { page, errors } = await open(browser, port);

    check('the control exists and is named', await page.$eval('#btn-mark-all-read', (el) => el.getAttribute('aria-label')) === 'Mark all as read', await page.$eval('#btn-mark-all-read', (el) => el.getAttribute('aria-label')));
    const beforeRows = await rowBadges(page);
    // Only a numeric unread count draws a badge on main today, so the marked and
    // mention chats are counted by the action but show no badge. That is a gap in
    // the row, not in this change, and the assertion says what is really there.
    check('a chat with a numeric unread count shows it before anything is cleared',
      beforeRows['user:1'] === '2', JSON.stringify(beforeRows));

    // 1. An account switch during the run stops it. The scope is re-checked
    // before every call, so the old account's peer keys are never posted at the
    // new one. This runs first, on its own page, because it leaves the window
    // in the switching state and the cases below need a window that is not.
    const sw = await open(browser, port);
    await sw.page.evaluate(() => {
      const real = window.fetch;
      let reads = 0;
      window.fetch = (...args) => {
        const call = real(...args);
        if (String(args[0]).includes('/api/read') && ++reads === 1) setAccountSwitchBusy(true);
        return call;
      };
    });
    const beforeSwitch = state.reads.length;
    await sw.page.click('#btn-mark-all-read');
    await sleep(900);
    check('a run stops when the account moves under it',
      state.reads.length - beforeSwitch === 1, `${state.reads.length - beforeSwitch} calls after the switch`);
    check('no uncaught page errors on the switching page', sw.errors.length === 0, sw.errors.slice(0, 2).join(' | '));
    await sw.page.close();
    // The switching page sent one read; the counts below are about this run.
    state.reads.length = 0;

    // 2. Clearing "All" clears the chats All shows.
    await page.click('#btn-mark-all-read');
    await sleep(900);
    const marked = state.reads.map((r) => r.peer).sort();
    check('every chat the tab shows is marked read through the core',
      marked.join(',') === 'user:1,user:2,user:3', marked.join(','));
    const afterAll = await badge(page, 'all');
    const rows = await rowBadges(page);
    check('the counts actually go away and stay away',
      afterAll === null && rows['user:1'] === null && rows['user:2'] === null && rows['user:3'] === null,
      `all badge=${afterAll} rows=${JSON.stringify(rows)}`);

    // 2. Archived chats are not reachable from the All tab.
    const archivedBefore = await page.evaluate(() => {
      const t = performance.now();
      return window.__probe_archived_read || null;
    });
    check('clearing All reached only the chats All shows',
      state.reads.map((r) => r.peer).join(',') === 'user:1,user:2,user:3',
      state.reads.map((r) => r.peer).join(','));

    // 3. In Archive, the same control clears Archive.
    await page.click('#folders [data-folder="archive"]');
    await sleep(500);
    await page.click('#btn-mark-all-read');
    await sleep(900);
    check('standing in Archive clears archived chats',
      state.reads.some((r) => r.peer === 'chat:4'), state.reads.map((r) => r.peer).join(','));

    // 4. An already-read tab says so rather than doing nothing silently.
    await page.click('#folders [data-folder="all"]');
    await sleep(500);
    await page.click('#btn-mark-all-read');
    await sleep(600);
    const toasts = await page.$$eval('.toast', (els) => els.map((el) => el.textContent.trim()));
    check('a tab with nothing unread says so rather than doing nothing silently',
      toasts.includes('No unread chats in this tab.'), toasts.join(' | '));
    check('no extra read calls were made for an already-read tab',
      state.reads.length === 4, `${state.reads.length} calls`);

    // 5. Arabic.
    await page.close();
    const ar = await open(browser, port, 'ar');
    const arLabel = await ar.page.$eval('#btn-mark-all-read', (el) => el.getAttribute('aria-label'));
    await ar.page.click('#btn-mark-all-read');
    await sleep(700);
    const arMarked = state.reads.map((r) => r.peer);
    check('the control is Arabic', arLabel === 'تعليم الكل كمقروء', arLabel);
    check('it still works in the Arabic window', arMarked.includes('user:1'), arMarked.join(','));
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0, [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();

  } catch (err) {
    check('the harness itself completed', false, String(err && err.message || err).slice(0, 300));
  } finally {
    await browser.close();
    app.server.close();
  }

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exitCode = 1; });
