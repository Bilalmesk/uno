// A sticker and a gif hold their own shape while they load.
//
//   node test/ui/media-shapes.js
//
// Self-contained like chat-list-paging.js: it serves web/static itself.
// Before this, a sticker was drawn as a card with a label and a "Loading
// preview…" line, and a gif the same, so the row changed size twice: once when
// the words appeared and again when the picture did. Telegram sends both with
// their own width and height, so the box can be the picture's shape from the
// first paint, with the words left to a screen reader.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
};

const media = (id, kind, info) => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 100 + id,
  media_kind: kind, media_json: info ? JSON.stringify(info) : '',
  text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
});

// A square sticker with its own dimensions, a wide gif, and a sticker that
// reported none - which keeps the label, because a card is all there is.
const MESSAGES = [
  media(801, 'sticker', { mime: 'image/webp', size: 9000, w: 512, h: 512 }),
  media(802, 'gif', { mime: 'video/mp4', size: 9000, duration: 2, w: 320, h: 180 }),
  media(803, 'sticker', { mime: 'image/webp', size: 9000 }),
];

const DIALOG = {
  peer: PEER,
  dialog: {
    peer_key: 'user:1', pinned: false, unread: 0, top_message: 803,
    read_outbox: 803, read_inbox: 803, folder: 0, order_ts: NOW,
  },
  last: MESSAGES[2],
};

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
    if (p === '/api/dialogs') return json(res, { dialogs: [DIALOG], chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 803, read_inbox: 803 });
    }
    if (p === '/api/read' || p === '/api/read-partial') return json(res, {});
    // No picture ever arrives: the request is held, so the row stays in the
    // state under test - the one before the picture does.
    if (p === '/api/media-b64') return;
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
  let failed = true;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg');
    await sleep(700);

    const box = (selector) => page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const status = el.querySelector('.inline-preview-status');
      const sr = status ? status.getBoundingClientRect() : { width: 0, height: 0 };
      return {
        w: Math.round(r.width), h: Math.round(r.height),
        label: !!el.querySelector('strong'),
        // A status line is a word where a shape belongs. In a shaped box it is
        // left for a screen reader, so its own box collapses to nothing.
        spoken: Math.round(sr.width) <= 2 && Math.round(sr.height) <= 2,
      };
    }, selector);

    const sticker = await box('.msg[data-id="801"] .inline-sticker');
    check('a sticker is drawn in its own square shape',
      sticker && Math.abs(sticker.h / sticker.w - 1) < 0.08, JSON.stringify(sticker));

    const gif = await box('.msg[data-id="802"] .inline-anim');
    check('a gif is drawn in its own 16:9 shape',
      gif && Math.abs(gif.h / gif.w - 180 / 320) < 0.08, JSON.stringify(gif));

    // The words are what the shape replaced: a screen reader still gets them.
    check('a shaped gif puts no words where the picture belongs',
      gif && gif.spoken && !gif.label, JSON.stringify(gif));
    check('a shaped sticker puts no words where the picture belongs',
      sticker && sticker.spoken, JSON.stringify(sticker));

    // The control: a sticker with no reported dimensions keeps the card and
    // the words, because there is no shape to draw.
    const unknown = await box('.msg[data-id="803"] .inline-sticker');
    const unknownShaped = await page.$('.msg[data-id="803"] .inline-sticker.shaped');
    check('a sticker with no dimensions keeps its card and its words',
      unknown && !unknown.spoken && !unknownShaped, JSON.stringify(unknown));

    // A picture of it, because the point is what the row looks like while the
    // picture is still on its way.
    await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', 'media-shapes.png') });

    check('the page threw no errors', errors.length === 0, errors.join(' | '));
    failed = results.some((r) => !r.ok);
  } finally {
    await browser.close();
    app.server.closeAllConnections?.();
    app.server.close();
  }

  for (const r of results) console.log(`${r.ok ? 'ok' : 'FAIL'} ${r.name}${r.detail ? ` :: ${r.detail}` : ''}`);
  console.log(failed ? 'FAILED' : 'passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
