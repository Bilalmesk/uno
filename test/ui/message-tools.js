// Two surfaces, one question: does each control still do its job, and does it
// hold up in Arabic and in a window at its narrowest?
//
// The message row used to be six font glyphs floating over the bubble, and the
// header was five buttons with five unrelated drawings. Both are now one
// control each, in the app's own 24-box icon grammar. This harness checks the
// two things a redesign can quietly break: an action that is no longer
// reachable, and a row that stops fitting when the window narrows or the
// reading direction flips.
//
//   node test/ui/message-tools.js
//
// Self-contained: it serves web/static itself.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = {
  key: 'channel:80', kind: 'channel', id: 80, access_hash: 0, title: 'Uno Design',
  username: 'unodesign', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: 0, status: '', status_at: 0, participants_count: 4218,
};
const now = Math.floor(Date.now() / 1000);
const MESSAGES = [
  ['A message from the other person, long enough to wrap onto a second line.', false],
  ['And the reply, which is mine, so its sheet carries edit and delete for everyone.', true],
  ['A third line so the row above has a neighbour to sit against.', false],
].map(([text, out], i) => ({
  peer_key: 'channel:80', msg_id: 900 + i, sender_key: out ? 'user:1' : 'user:2',
  ts: now - (3 - i) * 90, text, media_kind: '', media_json: '', entities: '',
  out, reply_to: 0, edit_ts: 0, reactions: '',
}));

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
      self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs: [{
      peer: PEER, dialog: { peer_key: 'channel:80', pinned: false, unread: 0, top_message: 902,
        read_outbox: 902, read_inbox: 902, folder: 0, order_ts: now }, last: MESSAGES[2] }] });
    if (p === '/api/messages') return json(res, { messages: MESSAGES,
      peers: { 'channel:80': PEER, 'user:1': { ...PEER, key: 'user:1', kind: 'user', id: 1, title: 'Bilal Meskine' },
        'user:2': { ...PEER, key: 'user:2', kind: 'user', id: 2, title: 'Karim El Yaagoubi' } },
      read_outbox: 902, read_inbox: 902, pinned: [] });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (p.startsWith('/api/')) return json(res, { ok: true, stories: [], pinned: [] });
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

const HEADER_TOOLS = ['btn-chat-search', 'btn-shared-media', 'btn-vault', 'btn-chat-actions'];
const ROW_TOOLS = ['reply', 'menu'];

// Luminance of an rgb() string, and the contrast between two of them.
function rgb(css) {
  const n = (css.match(/[0-9.]+/g) || []).map(Number);
  return n.slice(0, 3);
}
function lum(c) {
  const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const errors = [];
  try {
    for (const [width, height, lang] of [[1440, 900, 'en'], [960, 600, 'en'], [1440, 900, 'ar'], [960, 600, 'ar']]) {
      const page = await browser.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.setViewport({ width, height });
      if (lang === 'ar') await page.evaluateOnNewDocument(() => Object.defineProperty(navigator, 'language', { get: () => 'ar' }));
      await page.goto(`${base}/#peer=channel:80`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.msg[data-id="901"]', { timeout: 8000 });
      await sleep(400);
      const tag = `${width}x${height} ${lang}`;

      // ---- The header: four tools in one cluster, inside the header. Reload
      // moved into the chat-actions menu, which is where a person looks for it. ----
      const head = await page.evaluate((ids) => {
        const head = document.querySelector('.chat-head');
        const cluster = document.querySelector('.chat-head-actions');
        const r = cluster.getBoundingClientRect(), h = head.getBoundingClientRect();
        const buttons = ids.map((id) => {
          const b = document.getElementById(id);
          if (!b) return { id, missing: true };
          const br = b.getBoundingClientRect();
          const svg = b.querySelector('svg');
          return { id, w: Math.round(br.width), h: Math.round(br.height), x: Math.round(br.x),
            svg: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
            shapes: svg ? svg.querySelectorAll('path,circle,rect').length : 0,
            label: b.getAttribute('aria-label') || '', expanded: b.getAttribute('aria-expanded') };
        });
        // Reading direction changes which neighbour is which, so the gap is
        // measured between the boxes sorted across the row, not by DOM order.
        const gaps = [];
        // Only what is on screen: the header can carry a control that this
        // account cannot use (the call buttons are hidden for a peer that takes
        // no calls), and a hidden element is not part of the row's spacing.
        const kids = [...cluster.children].map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 0)
          .sort((a, b) => a.left - b.left);
        for (let i = 1; i < kids.length; i++) gaps.push(Math.round(kids[i].left - kids[i - 1].right));
        return { cluster: { x: r.x, w: r.width, y: r.y, h: r.height }, head: { x: h.x, w: h.width, h: h.height },
          buttons, gaps, dir: document.documentElement.dir, sep: !!cluster.querySelector('.head-sep') };
      }, HEADER_TOOLS);
      const inside = head.cluster.x >= head.head.x - 1 && head.cluster.x + head.cluster.w <= head.head.x + head.head.w + 1;
      check(`${tag}: the header's four tools are all there, each with a drawn icon`,
        head.buttons.length === HEADER_TOOLS.length && head.buttons.every((b) => !b.missing && b.shapes > 0 && b.svg >= 15),
        head.buttons.map((b) => `${b.id}:${b.svg}px/${b.shapes}`).join(' '));
      check(`${tag}: the tools sit in one cluster inside the header`,
        inside && head.sep, `cluster ${Math.round(head.cluster.w)}px at ${Math.round(head.cluster.x)} in ${Math.round(head.head.w)}px`);
      check(`${tag}: the tools are spaced as one row, not four islands`,
        head.gaps.every((g) => g >= 0 && g <= 8), head.gaps.join(','));
      check(`${tag}: every header tool is a full hit target`,
        head.buttons.every((b) => b.w >= 28 && b.h >= 28), head.buttons.map((b) => `${b.w}x${b.h}`).join(' '));

      // ---- The message's own control. ----
      await page.hover('.msg[data-id="901"] .bubble');
      await sleep(250);
      const row = await page.evaluate((acts) => {
        const msg = document.querySelector('.msg[data-id="901"]');
        const pill = msg.querySelector('.msg-actions');
        const bubble = msg.querySelector('.bubble');
        const body = msg.querySelector('.bubble .body') || bubble;
        const p = pill.getBoundingClientRect(), b = bubble.getBoundingClientRect(), t = body.getBoundingClientRect();
        const pane = document.querySelector('.chat').getBoundingClientRect();
        const buttons = acts.map((act) => {
          const btn = pill.querySelector(`[data-act="${act}"]`);
          if (!btn) return { act, missing: true };
          const r = btn.getBoundingClientRect();
          return { act, w: Math.round(r.width), h: Math.round(r.height), label: btn.getAttribute('aria-label') || '',
            svg: btn.querySelector('svg') ? btn.querySelector('svg').querySelectorAll('path,circle,rect').length : 0,
            flip: getComputedStyle(btn).transform };
        });
        return {
          display: getComputedStyle(pill).display,
          pill: { x: p.x, y: p.y, w: p.width, h: p.height, right: p.right, bottom: p.bottom },
          bubble: { x: b.x, y: b.y, w: b.width, top: b.top },
          textTop: t.top,
          pane: { x: pane.x, right: pane.right },
          buttons,
          rounded: getComputedStyle(pill).borderRadius,
          bg: getComputedStyle(pill).backgroundColor,
          icon: getComputedStyle(pill.querySelector('button')).color,
        };
      }, ROW_TOOLS);
      check(`${tag}: hovering a message shows its control`, row.display === 'flex', row.display);
      check(`${tag}: the control carries reply and the door to the rest`,
        row.buttons.length === 2 && row.buttons.every((b) => !b.missing && b.svg > 0 && b.label),
        row.buttons.map((b) => `${b.act}:${b.svg}`).join(' '));
      check(`${tag}: every message tool is a full hit target`,
        row.buttons.every((b) => b.w >= 24 && b.h >= 24), row.buttons.map((b) => `${b.w}x${b.h}`).join(' '));
      check(`${tag}: the control stays inside the conversation`,
        row.pill.x >= row.pane.x - 1 && row.pill.right <= row.pane.right + 1,
        `pill ${Math.round(row.pill.x)}..${Math.round(row.pill.right)} in pane ${Math.round(row.pane.x)}..${Math.round(row.pane.right)}`);
      check(`${tag}: the control sits on the bubble's top edge without covering its text`,
        row.pill.bottom <= row.textTop + 1 && row.pill.bottom > row.bubble.top,
        `pill bottom ${Math.round(row.pill.bottom)}, bubble top ${Math.round(row.bubble.top)}, text top ${Math.round(row.textTop)}`);
      const flipped = row.buttons.filter((b) => b.flip && b.flip !== 'none').map((b) => b.act).sort().join(',');
      check(`${tag}: reply points at the reading direction`,
        lang === 'ar' ? flipped === 'reply' : flipped === '', `flipped: ${flipped || 'none'}`);
      check(`${tag}: the icons clear 3:1 against the control's own surface`,
        contrast(rgb(row.icon), rgb(row.bg)) >= 3,
        `${contrast(rgb(row.icon), rgb(row.bg)).toFixed(2)}:1 ${row.icon} on ${row.bg}`);

      // ---- Each action still does its job. ----
      const hoverRow = async () => { await page.hover('.msg[data-id="901"] .bubble'); await sleep(200); };
      await hoverRow();
      await page.click('.msg[data-id="901"] .msg-actions [data-act="reply"]');
      await sleep(250);
      check(`${tag}: Reply starts a reply`, await page.evaluate(() => !document.querySelector('#reply-bar').hidden));
      await page.click('#reply-cancel');
      await sleep(150);
      await hoverRow();
      // Forward, react and copy moved into the sheet, so the check moves with
      // them: the action still has to work, from where it now lives.
      await page.click('.msg[data-id="901"] .msg-actions [data-act="menu"]');
      await sleep(250);
      await page.click('#message-menu [data-message-menu-action="forward"]');
      await sleep(350);
      check(`${tag}: Forward from the sheet opens the chat picker to forward to`,
        await page.evaluate(() => !document.querySelector('#overlay').hidden &&
          document.querySelector('#palette-input').placeholder.length > 0));
      await page.click('#palette-input');
      await page.keyboard.press('Escape');
      await sleep(250);
      await hoverRow();
      await page.click('.msg[data-id="901"] .msg-actions [data-act="menu"]');
      await sleep(250);
      const sheet = await page.evaluate(() => {
        const menu = document.querySelector('#message-menu');
        return { open: !menu.hidden, acts: [...menu.querySelectorAll('[data-message-menu-action]')].map((b) => b.dataset.messageMenuAction) };
      });
      check(`${tag}: the ellipsis opens the sheet that holds the rest`,
        sheet.open && ['select', 'edit', 'delete'].every((a) => sheet.acts.includes(a)), sheet.acts.join(','));
      await page.keyboard.press('Escape');
      await sleep(200);

      // React last: the picker opens over the control it came from, so it
      // cannot be dismissed by clicking the control again.
      await hoverRow();
      await page.click('.msg[data-id="901"] .msg-actions [data-act="menu"]');
      await sleep(250);
      await page.click('#message-menu [data-message-menu-action="react"]');
      await sleep(250);
      check(`${tag}: React opens the reaction picker`,
        await page.evaluate(() => { const p = document.querySelector('.react-picker'); return !!p && !p.hidden; }));
      await page.mouse.click(640, 240);
      await sleep(200);

      // The header's own panels are covered by shared-media.js and
      // chat-actions.js; this harness is about the row they sit in.
      await page.close();
    }
    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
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
