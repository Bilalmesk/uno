// A reply quote is a bar, a name and the text. It used to carry a filled
// background as well, which is what AyuGram's "simple quotes and replies"
// removes; Telegram draws no fill behind a reply at all.
//
// The fixture has a reply from someone else and a reply in one's own message,
// in both languages and two themes, because the fill was drawn from a theme
// variable and a theme could reintroduce it without this noticing.
//
//   node test/ui/plain-quote.js
//
// Self-contained: it serves web/static and its own two-reply fixture, so no
// stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const NOW = Math.floor(Date.UTC(2026, 11, 18, 9, 14) / 1000);
const MESSAGES = [
  { peer_key: 'user:1', msg_id: 501, sender_key: 'user:1', ts: NOW, media_kind: '', media_json: '', text: 'the build is up, hashes on the release page', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  { peer_key: 'user:1', msg_id: 502, sender_key: 'user:1', ts: NOW + 60, media_kind: '', media_json: '', text: 'sending the build now', out: true, reply_to: 501, edit_ts: 0, reactions: '' },
  { peer_key: 'user:1', msg_id: 503, sender_key: 'user:1', ts: NOW + 120, media_kind: '', media_json: '', text: 'which one should I test first?', out: false, reply_to: 502, edit_ts: 0, reactions: '' },
];

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 503, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES[2].ts }, last: MESSAGES[2] }] });
    }
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 0, read_inbox: 0 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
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
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
}

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/#peer=user:1`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    for (const [lang, theme] of [['en', 'telegram-dark'], ['en', 'telegram-light'], ['ar', 'telegram-dark']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.evaluateOnNewDocument((l, t) => {
        localStorage.setItem('uno-lang', l);
        localStorage.setItem('uno-theme', t);
      }, lang, theme);
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.quote', { timeout: 20000 });
      await sleep(300);
      const applied = await page.evaluate(() => document.documentElement.dataset.theme);
      check(`the theme really applied (${lang}/${theme})`, applied === theme, `applied=${applied}`);

      const measured = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.quote'));
        return rows.map((q) => {
          const cs = getComputedStyle(q);
          const name = q.querySelector('.quote-name');
          const ncs = name ? getComputedStyle(name) : null;
          return {
            background: cs.backgroundColor,
            barWidth: cs.borderInlineStartWidth,
            barStyle: cs.borderInlineStartStyle,
            barColour: cs.borderInlineStartColor,
            nameColour: ncs ? ncs.color : '',
            out: !!q.closest('.msg.out'),
          };
        });
      });
      check(`the fixture draws a quote in someone else's message and one of mine (${lang})`,
        measured.length >= 2 && measured.some((q) => q.out) && measured.some((q) => !q.out),
        JSON.stringify(measured.map((q) => ({ out: q.out, bg: q.background }))));

      const painted = measured.filter((q) => q.background !== 'rgba(0, 0, 0, 0)' && q.background !== 'transparent');
      check(`no quote carries a background fill (${lang}/${theme})`, painted.length === 0,
        painted.map((q) => q.background).join(', '));

      check(`every quote keeps its bar and its coloured name (${lang}/${theme})`,
        measured.every((q) => parseFloat(q.barWidth) >= 2 && q.barStyle === 'solid' && !!q.barColour && !!q.nameColour),
        JSON.stringify(measured.map((q) => ({ bar: q.barWidth, colour: q.barColour, name: q.nameColour }))));

      // A fill that appears on hover is the same background, one state later.
      const box = await page.evaluate(() => {
        const r = document.querySelector('.quote').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      });
      await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
      await sleep(200);
      const hovered = await page.evaluate(() => {
        const q = document.querySelector('.quote');
        const cs = getComputedStyle(q);
        return { background: cs.backgroundColor, alpha: (cs.backgroundColor.match(/[\d.]+/g) || []).length };
      });
      const hoverAlpha = Number((hovered.background.match(/[\d.]+/g) || [])[3] || 1);
      check(`hovering tints the quote faintly, never with a solid block (${lang}/${theme})`,
        hovered.background === 'rgba(0, 0, 0, 0)' || hoverAlpha <= 0.08,
        `${hovered.background}`);

      // The quote is still the way back to the message it quotes.
      const jumps = await page.evaluate(() => !!document.querySelector('.quote[data-quote]'));
      check(`the quote is still a way back to the original (${lang}/${theme})`, jumps, `data-quote=${jumps}`);
      check(`no page errors (${lang}/${theme})`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
