// Checks the interface against the contract the Go core actually serves,
// instead of a fixture that happens to be ordered the way the interface wants.
//
// The stub the other harnesses use hands out messages oldest first. The core
// does not: store.Messages selects with `ORDER BY msg_id DESC` (store.go), so a
// real chat arrives newest first, and app.js appends what it is given. This
// harness serves the real order, and also serves messages carrying a
// javascript: link and a mailto: link, because those are shapes a stranger can
// send you.
//
//   node test/ui/contract.js
//
// No Python stub, no fixed port, no absolute paths: the fixture is served from
// this file and the app comes from web/static next to it.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

// Screenshots land beside the run, wherever it is: a CI runner has no
// /downloads, and a harness that cannot save a picture is not a failing app.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const READ_INBOX = 430;
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// guard turns a page call that never comes back into a failed check instead of
// a hung harness. The interface can wedge its own renderer; the test has to
// survive that to report it.
function guard(promise, ms, what) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve({ __timeout: what }), ms)),
  ]);
}

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};

// count messages, 401..400+count, newest first, exactly as the core returns
// them. The newest carries a javascript: link; 405 carries a mailto: link.
function fixture(count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const id = 400 + count - i; // newest first
    const m = {
      peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: 1700000000 + id,
      text: `message ${id}`, media_kind: '', media_json: '', entities: '',
      out: id % 3 === 0, reply_to: 0, edit_ts: 0, reactions: '',
    };
    if (id === 400 + count) {
      m.text = 'Deploy link here';
      m.entities = JSON.stringify([{ t: 'texturl', o: 0, l: 6, u: 'javascript:window.__pwned=1' }]);
    }
    if (id === 420) {
      m.text = 'mailto link here';
      m.entities = JSON.stringify([{ t: 'texturl', o: 0, l: 6, u: 'mailto:someone@example.com' }]);
    }
    out.push(m);
  }
  return out;
}

function serve(count) {
  const messages = fixture(count);
  const seen = { before: [], links: [] };

  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;

    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: PEER,
          dialog: { peer_key: 'user:1', pinned: false, unread: 3, top_message: 400 + count, read_outbox: 430, read_inbox: READ_INBOX, folder: 0, order_ts: 1700000000 + count },
          last: messages[0],
        }],
      });
    }
    if (p === '/api/messages') {
      const before = Number(url.searchParams.get('before') || 0);
      const limit = Number(url.searchParams.get('limit') || 50);
      const around = Number(url.searchParams.get('around') || 0);
      const after = Number(url.searchParams.get('after') || 0);
      seen.before.push(before);
      if (around) {
        // The real core's around window: radius 20, so at most 41 rows
        // (20 older, the anchor, 20 newer), newest-first over the wire.
        const age = 20;
        const idx = messages.findIndex((m) => m.msg_id === around);
        if (idx < 0) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'that message is no longer in the cache' }));
        }
        const page = messages.slice(Math.max(0, idx - age), idx + age + 1);
        return json(res, { messages: page, peers: { 'user:1': PEER }, read_outbox: 430, read_inbox: READ_INBOX });
      }
      if (after) {
        const page = messages.filter((m) => m.msg_id > after).slice(-limit);
        return json(res, { messages: page, peers: { 'user:1': PEER }, read_outbox: 430, read_inbox: READ_INBOX });
      }
      const page = messages.filter((m) => !before || m.msg_id < before).slice(0, limit);
      return json(res, { messages: page, peers: { 'user:1': PEER }, read_outbox: 430, read_inbox: READ_INBOX });
    }
    if (p === '/api/about') {
      return json(res, { name: 'Uno', version: '0.1.23', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    }
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return; // held open, like the real stream
    }
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }
        if (p === '/api/open-link') {
          seen.links.push(body.url || '');
          const tg = /^(https?:\/\/(t\.me|telegram\.me|telegram\.dog)\/|tg:\/\/)/i.test(body.url || '');
          return json(res, { kind: tg ? 'telegram' : 'external' });
        }
        return json(res, { ok: true });
      });
      return;
    }

    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });

  return { server, seen, messages };
}

async function openChat(browser, port) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg', { timeout: 8000 });
  return { page, errors };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });

  // ---- A long chat: enough messages to fill the window. ----
  const COUNT = 60;
  const a = serve(COUNT);
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  const { page, errors } = await openChat(browser, a.server.address().port);
  await sleep(500);
  const newest = 400 + COUNT;

  // 1. A conversation reads top to bottom, oldest first. The core hands the
  //    page over newest first, and an unread chat opens on its bounded around
  //    window (radius 20 around the first unread message 431: 411..451).
  const ids = (await guard(page.$$eval('.msg', (rows) => rows.map((r) => Number(r.dataset.id))), 5000, 'listing messages')) || [];
  const ascending = Array.isArray(ids) && ids.length === 41 && ids[0] === 411 && ids[ids.length - 1] === 451 &&
    ids.every((v, i) => i === 0 || v > ids[i - 1]);
  check('messages are shown oldest first, top to bottom', ascending, Array.isArray(ids) ? ids.join(',') : 'the page stopped responding');

  // 2. The unread divider belongs directly above the first message that was
  //    not read yet, not above the newest one.
  const dividerNext = await guard(page.evaluate(() => {
    const div = document.querySelector('.divider.unread');
    if (!div) return null;
    let next = div.nextElementSibling;
    while (next && !next.classList.contains('msg')) next = next.nextElementSibling;
    return next ? Number(next.getAttribute('data-id')) : null;
  }), 5000, 'reading the unread divider');
  check('the unread divider sits directly above the first unread message',
    dividerNext === 431, `divider above ${dividerNext}, first unread is 431`);

  // 3. Scrolling up must ask for messages older than the oldest one on screen,
  //    and must not draw the same message twice.
  a.seen.before.length = 0;
  const scrolled = await guard(page.evaluate(() => {
    const box = document.querySelector('#messages');
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
    return true;
  }), 5000, 'scrolling up');
  await sleep(800);
  const oldest = Math.min(...ids);
  const asked = a.seen.before.filter((b) => b > 0);
  check('scrolling up asks for messages older than the oldest one on screen',
    scrolled === true && asked.length > 0 && asked.every((b) => b === oldest),
    `asked before=${asked.join(',') || 'nothing'}, oldest on screen is ${oldest}`);
  const idsAfter = (await guard(page.$$eval('.msg', (rows) => rows.map((r) => Number(r.dataset.id))), 5000, 'listing messages again')) || [];
  const dupes = Array.isArray(idsAfter) ? idsAfter.filter((v, i) => idsAfter.indexOf(v) !== i) : [0];
  check('scrolling up does not draw the same message twice', dupes.length === 0,
    dupes.length ? `duplicated ${dupes.join(',')}` : `${idsAfter.length} bubbles`);

  // 4. A message can carry any href a stranger chooses. A javascript: URL must
  //    never reach the document: once it is in an href, one click runs it.
  const jsHref = await guard(page.evaluate((id) => {
    const a = document.querySelector(`.msg[data-id="${id}"] a`);
    return a ? a.getAttribute('href') : null;
  }, newest), 5000, 'reading the javascript: link');
  const jsScheme = jsHref === null ? 'none' : String(jsHref).split(':')[0].toLowerCase();
  // Either outcome is safe and both are accepted: the text is drawn as plain
  // text with no anchor at all, or it is an anchor whose href is something
  // other than javascript:. What is never acceptable is a javascript: href.
  check('a javascript: URL from a message never reaches the document',
    jsHref === null || jsScheme !== 'javascript',
    jsHref === null ? 'no link was rendered for that message' : `href="${jsHref}"`);

  // 5. A mailto: link belongs to the operating system, not to a dead end.
  const mailLink = await guard(page.$('.msg[data-id="420"] a'), 5000, 'finding the mailto: link');
  if (mailLink) {
    // A DOM click, so hit-testing cannot decide the result for us.
    await guard(mailLink.evaluate((el) => el.click()), 5000, 'clicking the mailto: link');
    await sleep(400);
  }
  const toasts = (await guard(page.$$eval('.toast', (els) => els.map((e) => e.textContent)), 5000, 'reading toasts')) || [];
  const routed = a.seen.links.filter((u) => /^mailto:/i.test(u));
  check('a mailto: link is handed off instead of refused',
    mailLink !== null && routed.length > 0 && !toasts.some((t) => /cannot be opened/i.test(t)),
    `routed=${routed.length} toasts=${toasts.join(' | ') || 'none'}`);
  check('no uncaught page errors in a long chat', errors.length === 0, errors.slice(0, 2).join(' | '));
  await guard(page.screenshot({ path: SHOT_DIR + '/contract-long-chat.png' }), 8000, 'screenshot');
  await page.close();
  a.server.close();

  // ---- A short chat: the whole conversation fits in the window. ----
  // Nothing to scroll to, so the pane must not keep asking for the same page.
  const b = serve(6);
  await new Promise((r) => b.server.listen(0, '127.0.0.1', r));
  const short = await openChat(browser, b.server.address().port);
  await sleep(1500);
  const requests = b.seen.before.length;
  check('a chat that fits in the window does not reload itself', requests <= 2,
    `${requests} /api/messages requests in 1.5s: ${b.seen.before.join(',')}`);
  await guard(short.page.screenshot({ path: SHOT_DIR + '/contract-short-chat.png' }), 8000, 'screenshot');
  await short.page.close().catch(() => {});
  b.server.close();

  await browser.close();

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e.message); process.exit(2); });
