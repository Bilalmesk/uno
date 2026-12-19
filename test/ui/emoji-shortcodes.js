// A shortcode is an emoji's name between colons: typing ":smi" offers smile and
// Enter puts the emoji in the message. The part worth testing is not that a list
// appears - it is that the list is never in the way: it must not open on the
// colon in "http://" or in "10:30", Enter must take the row instead of sending
// the message, and Escape must leave the typed text alone.
//
//   node test/ui/emoji-shortcodes.js
//
// Self-contained: it serves web/static and its own one-message fixture, so no
// stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const NOW = Math.floor(Date.UTC(2026, 11, 19, 9, 14) / 1000);
const MESSAGES = [
  { peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: NOW, media_kind: '', media_json: '', text: 'the build is up', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
];

function serve(onSend) {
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
      return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 701, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES[0].ts }, last: MESSAGES[0] }] });
    }
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 0, read_inbox: 0 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') {
      req.on('data', () => {});
      req.on('end', () => {
        if (p === '/api/send') onSend();
        json(res, { ok: true });
      });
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
  let sends = 0;
  const server = serve(() => { sends++; });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/#peer=user:1`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  const readList = (page) => page.evaluate(() => {
    const list = document.querySelector('#shortcode-pop');
    const box = document.querySelector('#composer');
    const rows = Array.from(list.querySelectorAll('[data-shortcode]'));
    const chosen = rows.find((r) => r.getAttribute('aria-selected') === 'true');
    const lr = list.getBoundingClientRect();
    // Measured against the composer footer, not the textarea: the footer is
    // what the list is positioned inside, and the textarea starts after the
    // four tool buttons.
    const cr = document.querySelector('.composer').getBoundingClientRect();
    return {
      open: !list.hidden && rows.length > 0,
      names: rows.map((r) => r.dataset.shortcode),
      emoji: rows.map((r) => r.querySelector('.shortcode-emoji').textContent),
      chosen: chosen ? chosen.dataset.shortcode : '',
      value: box.value,
      above: Math.round(cr.top - lr.bottom),
      insideStart: Math.round(lr.left - cr.left),
      insideEnd: Math.round(cr.right - lr.right),
    };
  });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
      await page.goto(base, { waitUntil: 'networkidle2' });
      await page.waitForFunction((peer) => {
        const box = document.querySelector('#composer');
        return state.status?.state === 'ready' && state.active === peer &&
          box?.getClientRects().length > 0 && !box.disabled && !box.readOnly;
      }, {}, PEER.key);
      const type = async (text) => {
        await page.click('#composer');
        await page.evaluate(() => { const box = document.querySelector('#composer'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); });
        await page.keyboard.type(text, { delay: 12 });
        await sleep(120);
      };

      // A name being typed opens the list, with the name and its emoji on the row.
      await type(':smi');
      let seen = await readList(page);
      check(`typing ":smi" offers the emoji named smile (${lang})`,
        seen.open && seen.names.includes('smile'), JSON.stringify({ open: seen.open, names: seen.names }));
      check(`the row shows the emoji it stands for (${lang})`,
        seen.emoji.includes('😄'), JSON.stringify(seen.emoji));
      check(`the list sits above the composer and inside its width (${lang})`,
        seen.above >= 0 && seen.above < 40 && seen.insideStart >= -1 && seen.insideEnd >= -1,
        JSON.stringify({ above: seen.above, start: seen.insideStart, end: seen.insideEnd }));

      // Enter takes the row. The message is not sent by the same press.
      const before = sends;
      await page.keyboard.press('Enter');
      await sleep(200);
      seen = await readList(page);
      check(`Enter puts the emoji in the message and sends nothing (${lang})`,
        seen.value === '😄' && sends === before, `value="${seen.value}" sends ${before}->${sends}`);
      check(`the list closes once the name is gone (${lang})`, !seen.open, JSON.stringify(seen.names));

      // Enter again, with the list closed, is a send.
      await page.keyboard.press('Enter');
      await sleep(300);
      check(`Enter with no list open still sends (${lang})`, sends === before + 1, `sends ${before}->${sends}`);

      // Escape leaves what was typed.
      await type('ok :tad');
      seen = await readList(page);
      const offered = seen.open;
      await page.keyboard.press('Escape');
      await sleep(120);
      seen = await readList(page);
      check(`Escape closes the list and keeps the typed text (${lang})`,
        offered && !seen.open && seen.value === 'ok :tad', JSON.stringify({ offered, open: seen.open, value: seen.value }));

      // The arrow keys move the chosen row, and Enter takes the chosen one.
      await type(':heart');
      await page.keyboard.press('ArrowDown');
      await sleep(120);
      const moved = await readList(page);
      await page.keyboard.press('Enter');
      await sleep(200);
      const taken = await readList(page);
      check(`the arrow keys choose a row and Enter takes that row (${lang})`,
        moved.open && moved.chosen !== 'heart' && taken.value === moved.emoji[moved.names.indexOf(moved.chosen)],
        JSON.stringify({ chosen: moved.chosen, value: taken.value }));

      // Let the browser and IME keep their keys while a choice is visible.
      await type(':heart');
      const initial = await readList(page);
      const prior = sends;
      const handled = await page.evaluate(() => {
        const box = document.querySelector('#composer');
        const caught = [];
        for (const key of ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape']) {
          for (const mode of [{ isComposing: true }, { keyCode: 229 }]) {
            const event = new KeyboardEvent('keydown', { key, ...mode, bubbles: true, cancelable: true });
            if (!box.dispatchEvent(event)) caught.push([key, mode]);
          }
        }
        return caught;
      });
      const afterIME = await readList(page);
      check(`IME navigation and confirmation stay with the input method (${lang})`,
        initial.open && afterIME.open && initial.chosen === afterIME.chosen &&
        afterIME.value === ':heart' && !handled.length && sends === prior, JSON.stringify(handled));
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
      check(`Shift+Enter adds a newline with the list open (${lang})`,
        (await readList(page)).value === ':heart\n' && sends === prior);
      await type(':smi');
      const tabOpen = (await readList(page)).open;
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      check(`Shift+Tab leaves the composer without accepting (${lang})`,
        tabOpen && await page.$eval('#composer', box => box !== document.activeElement && box.value === ':smi') &&
        sends === prior);

      // A click on a row inserts too, and the caret stays in the composer.
      await type('nice :tad');
      const clicked = await page.evaluate(() => {
        const row = document.querySelector('#shortcode-pop [data-shortcode]');
        if (!row) return null;
        const name = row.dataset.shortcode;
        row.click();
        return { name, value: document.querySelector('#composer').value, focused: document.activeElement === document.querySelector('#composer') };
      });
      check(`clicking a row inserts its emoji and leaves the caret in the composer (${lang})`,
        !!clicked && clicked.value === 'nice 🎉' && clicked.focused, JSON.stringify(clicked));

      // The three colons that are not shortcodes.
      for (const [label, text] of [['a name nobody has', ':zzzz'], ['an address', 'see http://example.com'], ['a time', '10:30']]) {
        await type(text);
        seen = await readList(page);
        check(`no list opens for ${label} (${lang})`, !seen.open, JSON.stringify({ text, names: seen.names }));
      }

      // A colon glued to a word is punctuation, not the start of a name. This is
      // the row with teeth: the name after it is real, so the list opens here the
      // moment the word-start rule is dropped. The address and the time above
      // cannot prove that on their own - neither of them ends in a name.
      await type('hello:smile');
      seen = await readList(page);
      check(`no list opens for a colon glued to a word (${lang})`, !seen.open, JSON.stringify(seen.names));
      await type('مرحبا:smile');
      seen = await readList(page);
      check(`no list opens for a colon glued to an Arabic word (${lang})`, !seen.open, JSON.stringify(seen.names));
      await type('ratio 3:2');
      seen = await readList(page);
      check(`no list opens mid-word (${lang})`, !seen.open, JSON.stringify(seen.names));

      check(`no page errors (${lang})`, errors.length === 0, errors.join(' | '));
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
