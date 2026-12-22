// The one-time move of the old default palette, which every other theme
// harness opts out of by setting the marker itself. Without this file the
// migration has no test: if the condition inverted, or the marker were written
// on the wrong branch, nothing would go red and the only symptom would be one
// person's app changing colour once.
//
// Self-contained: it serves web/static itself, the way theme-state-contrast
// does, so it does not depend on which fixture the runner has listening.
//
//   node test/ui/theme-migration.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const MARKER = 'uno-theme-followed-default';
const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};
const MESSAGES = [{
  peer_key: 'user:1', msg_id: 501, sender_key: 'user:1', ts: 1700000501,
  text: 'A message so the conversation opens', media_kind: '', media_json: '',
  entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
}];

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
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
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 501, read_outbox: 501, read_inbox: 501, folder: 0, order_ts: 1700000501 },
          last: MESSAGES[0],
        }],
      });
    }
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 501, read_inbox: 501 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/settings' || p === '/api/ghost' || p === '/api/keep') return json(res, {});
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') {
      req.on('data', () => {});
      req.on('end', () => json(res, { ok: true }));
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

const CASES = [
  // A fresh install starts on the redesign's palette and is written down.
  { name: 'fresh install', stored: null, marker: null, theme: 'uno-mint', kept: 'uno-mint', marked: null },
  // The old default, never chosen: it follows once and says so.
  { name: 'old default, never chosen', stored: 'telegram-dark', marker: null, theme: 'uno-mint', kept: 'uno-mint', marked: '1' },
  // Any other stored palette is a choice, and a choice is not overwritten.
  { name: 'another palette, never marked', stored: 'graphite', marker: null, theme: 'graphite', kept: 'graphite', marked: null },
  { name: 'another palette, marked', stored: 'parchment', marker: '1', theme: 'parchment', kept: 'parchment', marked: '1' },
  // Going back to the old default sticks: the marker stops the move repeating.
  { name: 'went back to the old default', stored: 'telegram-dark', marker: '1', theme: 'telegram-dark', kept: 'telegram-dark', marked: '1' },
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const app = serve();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  try {
    for (const item of CASES) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.evaluateOnNewDocument((stored, marker, key) => {
        localStorage.removeItem('uno-theme');
        localStorage.removeItem(key);
        if (stored) localStorage.setItem('uno-theme', stored);
        if (marker) localStorage.setItem(key, marker);
      }, item.stored, item.marker, MARKER);
      await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForSelector('#composer', { visible: true, timeout: 20000 });
      const seen = await page.evaluate((key) => ({
        theme: document.documentElement.dataset.theme,
        kept: localStorage.getItem('uno-theme'),
        marked: localStorage.getItem(key),
        select: document.querySelector('#theme')?.value,
      }), MARKER);
      assert.deepEqual(errors, [], `${item.name}: no page errors`);
      assert.equal(seen.theme, item.theme, `${item.name}: the applied palette`);
      assert.equal(seen.kept, item.kept, `${item.name}: the stored palette`);
      assert.equal(seen.marked, item.marked, `${item.name}: the marker`);
      assert.equal(seen.select, item.kept, `${item.name}: Settings shows the palette in use`);
      console.log(`ok   ${item.name}: applied ${seen.theme}, stored ${seen.kept}, marker ${seen.marked}`);
      await context.close();
    }
    console.log('Theme migration: a fresh install starts on Uno Mint, the old default follows once, a chosen palette is never overwritten, and going back sticks.');
  } finally {
    await browser.close();
    app.server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
