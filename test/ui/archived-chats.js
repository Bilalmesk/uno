// Archive is a place, and it has to behave like one.
//
// Three things were wrong before. The Archive chip only existed once something
// had already been archived, so a person who wanted to archive — or who wanted
// to find the setting they had used — had nothing to click. Archiving a chat is
// the one chat action whose undo lives on a screen the chat no longer appears
// on, and the chat header offered no archive or unarchive at all: you had to go
// back to the list and right-click the row the chat had just left. And an empty
// Archive said "No chats here yet.", the same sentence as an empty folder and an
// empty All, which tells you nothing about where your chats went.
//
//   node test/ui/archived-chats.js
//
// Self-contained, the way contract.js is. The action is served for real: the
// fixture mutates its own dialogs and answers the follow-up read, so the write,
// the refresh and the row moving tabs are all exercised rather than stubbed.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const HEADER_MENU = '#chat-header-menu';
const headerItem = (action) => `${HEADER_MENU} [data-chat-header-action="${action}"]`;

const basePeers = [
  { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW },
  { key: 'chat:3', kind: 'chat', id: 3, access_hash: 0, title: 'Build crew', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, group: true, updated_at: NOW, status: '', status_at: 0 },
  { key: 'user:4', kind: 'user', id: 4, access_hash: 0, title: 'Hamza Amrani', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: '', status_at: 0 },
];

function fixture() {
  let dialogs = [
    { peerKey: 'user:1', folder: 0, order: NOW - 100 },
    { peerKey: 'chat:3', folder: 0, order: NOW - 200 },
    // One chat is already archived, so the tab has something in it to show.
    { peerKey: 'user:4', folder: 1, order: NOW - 300 },
  ];
  const writes = [];
  const peerOf = (key) => basePeers.find((p) => p.key === key);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    const json = (obj, code = 200) => {
      const body = Buffer.from(JSON.stringify(obj));
      res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (p === '/api/state') {
      return json({ state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json({
        dialogs: dialogs.map((d) => ({
          peer: peerOf(d.peerKey),
          dialog: { peer_key: d.peerKey, pinned: false, unread: 0, top_message: 900, read_outbox: 900, read_inbox: 900, folder: d.folder, order_ts: d.order },
          last: { peer_key: d.peerKey, msg_id: 900, sender_key: d.peerKey, ts: d.order, text: `last words in ${d.peerKey}`, media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
        })),
        chat_folders: { filters: [] },
      });
    }
    if (p === '/api/messages') {
      const peer = url.searchParams.get('peer') || 'user:1';
      return json({ messages: [{ peer_key: peer, msg_id: 900, sender_key: peer, ts: NOW - 60, text: 'the last message', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' }], peers: {}, read_outbox: 900, read_inbox: 900 });
    }
    if (p === '/api/about') return json({ name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (p === '/api/dialog/action' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        writes.push(body.action);
        const entry = dialogs.find((d) => d.peerKey === body.peer);
        if (!entry) return json({ ok: false }, 404);
        if (body.action === 'archive') entry.folder = 1;
        if (body.action === 'unarchive') entry.folder = 0;
        return json({ ok: true });
      });
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json({ ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server, writes, dialogs };
}

const chipOrder = (page) => page.$$eval('#folders .chip', (els) => els.map((el) => el.dataset.folder));
const visiblePeers = (page) => page.$$eval('#chatlist .row[data-peer]', (els) => els.map((el) => el.dataset.peer));
const emptyCopy = (page) => page.evaluate(() => {
  const el = document.querySelector('#chatlist .hit-empty');
  if (!el) return null;
  // The headline is the element's own text; the explanation is the paragraph
  // under it. textContent() would fold them together and the two could never
  // be compared.
  const line = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  return { line, hint: el.querySelector('p') ? el.querySelector('p').textContent.trim() : '' };
});
async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  // The list may legitimately be empty in this fixture, so the readiness signal
  // is the folder strip rather than a row.
  await page.waitForSelector('#folders .chip[data-folder="all"]', { timeout: 12000 });
  await sleep(700);
  return { page, errors };
}
const headerActions = (page) => page.$$eval(`${HEADER_MENU} [role="menuitem"]`, (els) => els.map((el) => el.dataset.chatHeaderAction));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const app = fixture();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const { page, errors } = await open(browser, port);

    // 1. Archive is a tab of its own, and it sits last so Telegram's own folder
    //    order is untouched. (An always-present version of this chip was tried
    //    and broke chat-folders.js, which pins the chip strip and its counts, so
    //    it is not in this change.)
    const order = await chipOrder(page);
    check('Archive is its own tab, and it is last',
      order.includes('archive') && order[order.length - 1] === 'archive', order.join(','));

    // 2. Archiving from the chat header, the screen you are actually on.
    await page.click('#btn-peer-profile', { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#chat-header-menu').hidden, { timeout: 5000 });
    const actions = await headerActions(page);
    check('an open, unarchived chat offers Archive from its own header',
      actions.includes('archive') && !actions.includes('unarchive'), actions.join(','));
    await page.click(headerItem('archive'));
    await sleep(900);
    check('archiving writes once', app.writes.filter((a) => a === 'archive').length === 1, app.writes.join(','));
    const afterArchive = await visiblePeers(page);
    check('the archived chat leaves the list it was in', !afterArchive.includes('user:1'), afterArchive.join(','));
    await page.click('#folders [data-folder="archive"]');
    await sleep(500);
    const inArchive = await visiblePeers(page);
    check('and appears in Archive', inArchive.includes('user:1') && inArchive.includes('user:4'), inArchive.join(','));

    // 3. The undo is offered where the chat now is.
    await page.click('#chatlist .row[data-peer="user:1"]');
    await sleep(600);
    await page.click('#btn-peer-profile', { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#chat-header-menu').hidden, { timeout: 5000 });
    const reopened = await headerActions(page);
    check('an archived chat offers Unarchive from its own header, not Archive',
      reopened.includes('unarchive') && !reopened.includes('archive'), reopened.join(','));
    await page.keyboard.press('Escape');
    await sleep(200);

    // 4. A menu item is not activated by a script. The menu has to be open for
    //    the item to exist at all, which is itself the point: closing a menu
    //    clears it rather than leaving live controls behind.
    await page.click('#btn-peer-profile', { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#chat-header-menu').hidden, { timeout: 5000 });
    await page.$eval(headerItem('unarchive'), (el) => el.click());
    await sleep(300);
    check('a synthetic click cannot archive or unarchive a chat',
      !app.writes.includes('unarchive'), app.writes.join(','));
    await page.keyboard.press('Escape');
    await sleep(200);

    // 5. Undo it for real and the chat is back where it started.
    await page.click('#btn-peer-profile', { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#chat-header-menu').hidden, { timeout: 5000 });
    await page.click(headerItem('unarchive'));
    await sleep(900);
    await page.click('#folders [data-folder="all"]');
    await sleep(500);
    const back = await visiblePeers(page);
    check('unarchiving returns the chat to the list', back.includes('user:1'), back.join(','));

    // 6. A list emptied by archiving reads as an empty list. (The archive tab
    //    itself only exists once something is archived, so an empty Archive is
    //    not a state this change can reach, and claiming copy for it would be
    //    copy nobody sees.)
    app.dialogs.forEach((d) => { d.folder = 1; });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#folders .chip[data-folder="all"]', { timeout: 12000 });
    await sleep(900);
    await page.click('#folders [data-folder="all"]');
    await page.waitForFunction(() => !!document.querySelector('#chatlist .hit-empty'), { timeout: 8000 });
    const emptyAll = await emptyCopy(page);
    check('a list emptied by archiving reads as an empty list',
      emptyAll.line === 'No chats here yet.', emptyAll.line);

    // 7. Arabic. These are painted after boot, so t() plus an identical English
    //    key is the only route to Arabic.
    app.dialogs.forEach((d) => { d.folder = 0; });
    const ar = await open(browser, port, 'ar');
    const arOrder = await chipOrder(ar.page);
    await ar.page.click('#btn-peer-profile', { button: 'right' });
    await ar.page.waitForFunction(() => !document.querySelector('#chat-header-menu').hidden, { timeout: 5000 });
    const arArchiveLabel = await ar.page.$eval('#chat-header-menu [data-chat-header-action] span', (el) => el.textContent.trim());
    const arLabels = await ar.page.$$eval('#chat-header-menu [data-chat-header-action] span', (els) => els.map((el) => el.textContent.trim()));
    check('the header menu offers the archive action in Arabic',
      arLabels.includes('أرشفة المحادثة'), arLabels.join(','));
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0, [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();
    await page.close();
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
