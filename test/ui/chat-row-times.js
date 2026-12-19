// A chat row has to say when, not just what time.
//
// Every row showed a clock. A conversation whose last message was from three
// days ago read as "07:51 PM", which a person reads as today. The clock is now
// only used for today; yesterday, the weekday within the current week, and a
// date beyond that carry the distance instead.
//
//   node test/ui/chat-row-times.js
//
// Self-contained, the way contract.js is.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DAY = 86400;
// Built relative to now so the fixture stays true whenever it runs, but
// anchored to midday: the page's clock is shifted to match, so a chat two
// minutes old is "today" at any hour. Anchored to the real clock, a run in the
// first two minutes after midnight made that row yesterday and the assertion
// failed for reasons that had nothing to do with the labels.
const REAL_MS = Date.now();
const ANCHOR = new Date(REAL_MS);
ANCHOR.setHours(12, 0, 0, 0);
const CLOCK_SHIFT_MS = ANCHOR.getTime() - REAL_MS;
const NOW = Math.floor((REAL_MS + CLOCK_SHIFT_MS) / 1000);
const ROWS = [
  { key: 'user:11', title: 'Today Chat', age: 120 },
  { key: 'user:12', title: 'Yesterday Chat', age: DAY + 120 },
  { key: 'user:13', title: 'Three Days Chat', age: 3 * DAY },
  { key: 'user:14', title: 'Long Ago Chat', age: 40 * DAY },
  { key: 'user:15', title: 'Last Year Chat', age: 400 * DAY },
];
const LAST_YEAR = new Date((NOW - 400 * DAY) * 1000).getFullYear();

const PEERS = ROWS.map((r) => ({
  key: r.key, kind: 'user', id: Number(r.key.split(':')[1]), access_hash: 0, title: r.title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: '', status_at: 0,
}));

const serve = () => {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const dialogs = ROWS.map((r, i) => ({
      peer: PEERS[i],
      dialog: { peer_key: r.key, pinned: false, unread: 0, top_message: 900 + i, read_outbox: 900, read_inbox: 900, folder: 0, order_ts: NOW - r.age },
      last: { peer_key: r.key, msg_id: 900 + i, sender_key: r.key, ts: NOW - r.age, text: `last in ${r.title}`, media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
    }));
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'b', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs, chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: [], peers: {}, read_outbox: 0, read_inbox: 0 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': open\n\n'); return; }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
};

const times = (page) => page.$$eval('#chatlist .row[data-peer]', (els) => els.reduce((acc, el) => {
  acc[el.dataset.peer] = (el.querySelector('.row-time') || {}).textContent?.trim() || null;
  return acc;
}, {}));

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  // Same anchored clock the fixture was built from, so the page's "today" and
  // the fixture's ages agree whatever hour the suite runs.
  await page.evaluateOnNewDocument((shift) => {
    const Real = Date;
    const now = () => Real.now() + shift;
    class Anchored extends Real {
      constructor(...args) { if (args.length === 0) super(now()); else super(...args); }
      static now() { return now(); }
    }
    window.Date = Anchored;
  }, CLOCK_SHIFT_MS);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#chatlist .row[data-peer="user:15"]', { timeout: 8000 });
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
  const clock = /^\d{1,2}:\d{2}/;
  try {
    const { page, errors } = await open(browser, port);
    const t = await times(page);

    check('a chat active today shows the time', clock.test(t['user:11'] || ''), t['user:11']);
    check('a chat last used yesterday says yesterday', t['user:12'] === 'Yesterday', t['user:12']);
    check('a chat three days ago names the day of the week',
      t['user:13'] && t['user:13'] !== 'Yesterday' && !clock.test(t['user:13']), t['user:13']);
    check('a chat outside the current week shows a date',
      t['user:14'] && /\d/.test(t['user:14']) && !clock.test(t['user:14']), t['user:14']);
    check('a chat in another year shows the year, so it cannot be read as this year',
      (t['user:15'] || '').includes(String(LAST_YEAR)), t['user:15']);
    const distinct = new Set([t['user:12'], t['user:13'], t['user:14'], t['user:15']]);
    check('the four older rows do not collapse into the same label',
      distinct.size === 4, [...distinct].join(' | '));

    await page.close();
    const ar = await open(browser, port, 'ar');
    const a = await times(ar.page);
    check('yesterday is Arabic, not English left in an Arabic window',
      a['user:12'] !== 'Yesterday' && /أمس/.test(a['user:12'] || ''), a['user:12']);
    check('the day name is Arabic in the Arabic window',
      a['user:13'] !== t['user:13'] && /[^\x00-\x7F]/.test(a['user:13'] || ''), a['user:13']);
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0,
      [...errors, ...ar.errors].slice(0, 2).join(' | '));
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
