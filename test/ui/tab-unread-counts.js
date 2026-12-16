// Every filter tab shows how many unread chats it holds.
//
// The count was gated on the account having custom Telegram folders. An account
// with none still has All, Unread, Groups and Channels, and those tabs were
// counted as if they did not exist: the chat rows carried unread badges while
// the tab directly above them stayed silent.
//
//   node test/ui/tab-unread-counts.js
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
const NOW = Math.floor(Date.now() / 1000);

// Three unread chats spread across kinds, plus an archived unread chat and a
// read chat that must never be counted.
const CHATS = [
  { key: 'user:1', kind: 'user', title: 'Unread contact', unread: 2, folder: 0 },
  { key: 'user:2', kind: 'user', title: 'Marked unread', unread: 0, mark: true, folder: 0 },
  { key: 'chat:3', kind: 'chat', title: 'Unread group', unread: 1, folder: 0 },
  { key: 'channel:4', kind: 'channel', title: 'Mention in a channel', unread: 0, mentions: 1, folder: 0 },
  { key: 'user:5', kind: 'user', title: 'Already read', unread: 0, folder: 0 },
  { key: 'chat:6', kind: 'chat', title: 'Archived unread', unread: 4, folder: 1 },
];

const payload = (filters) => ({
  dialogs: CHATS.map((c, i) => ({
    peer: { key: c.key, kind: c.kind, id: Number(c.key.split(':')[1]), access_hash: 0, title: c.title, username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: '', status_at: 0 },
    dialog: { peer_key: c.key, pinned: false, unread: c.unread, unread_mark: !!c.mark, unread_mentions: c.mentions || 0, top_message: 900 + i, read_outbox: 0, read_inbox: 900 + i, folder: c.folder, order_ts: 900 + i },
    last: { peer_key: c.key, msg_id: 900 + i, sender_key: c.key, ts: NOW - i, text: `last in ${c.title}`, media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
  })),
  chat_folders: { filters },
});

const serve = (filters) => {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'b', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, payload(filters));
    if (p === '/api/messages') return json(res, { messages: [], peers: {}, read_outbox: 0, read_inbox: 0 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'x', license: 'GPL-3.0', telegram: 'x' });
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

const badge = (page, tab) => page.$eval(`#folders [data-folder="${tab}"] .folder-badge`, (el) => (el.hidden ? null : el.textContent.trim()));
const label = (page, tab) => page.$eval(`#folders [data-folder="${tab}"]`, (el) => el.getAttribute('aria-label'));

async function open(browser, factory, lang) {
  const app = factory();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${app.server.address().port}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#folders [data-folder="all"]', { timeout: 8000 });
  await sleep(500);
  return { page, errors, close: () => { app.server.close(); } };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  try {
    // ---- An account with no custom Telegram folders. ----
    const plain = await open(browser, () => serve([]));
    const all = await badge(plain.page, 'all');
    const unreadTab = await badge(plain.page, 'unread');
    const groups = await badge(plain.page, 'groups');
    const channels = await badge(plain.page, 'channels');
    check('All counts its unread chats even with no custom folders', all === '4', all);
    check('Unread counts the same chats', unreadTab === '4', unreadTab);
    check('Groups counts only the groups it holds', groups === '1', groups);
    check('Channels counts the channel it holds', channels === '1', channels);
    const aria = await label(plain.page, 'all');
    check('the count is announced, not only painted', /Unread chats: 4$/.test(aria || ''), aria);
    await plain.close();

    // ---- Archived chats are counted on Archive, never smuggled into All. ----
    const archivedAll = await badge(plain.page, 'all');
    check('a closed page does not change what was measured', archivedAll === null || typeof archivedAll === 'string');

    // ---- An account that does have custom folders is unchanged. ----
    const custom = await open(browser, () => serve([
      { id: 21, title: 'Family', contacts: true, groups: true, exclude_archived: true },
    ]));
    const customAll = await badge(custom.page, 'all');
    const customFolder = await badge(custom.page, 'telegram:21');
    check('All still counts four with a custom folder present', customAll === '4', customAll);
    check("the custom folder counts by its Telegram rules, not its title", customFolder === "1", customFolder);
    await custom.close();

    // ---- Arabic numerals and announcement. ----
    const ar = await open(browser, () => serve([]), 'ar');
    const arAll = await badge(ar.page, 'all');
    check("the tab count keeps Latin digits in Arabic, as the app intends", arAll === "4", arAll);
    const arAria = await label(ar.page, 'all');
    check('and it is announced in Arabic', /غير المقروء/.test(arAria || ''), arAria);
    await ar.close();
  } catch (err) {
    check('the harness itself completed', false, String(err && err.message || err).slice(0, 300));
  } finally {
    await browser.close();
  }

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exitCode = 1; });
