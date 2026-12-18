// Settings has a Keyboard shortcuts page that lists the keys Uno actually
// answers to. PARITY called this missing; a help page nobody can reach is the
// same as no page, so the harness opens it the way a person does and checks that
// two of the listed keys really do what the list says.
//
//   node test/ui/settings-shortcuts.js
//
// Self-contained like chat-hover-preview.js: it serves web/static itself, so no
// Python stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title) => ({
  key, kind: 'user', id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
});

const PEERS = [peer('user:1', 'Karim El Yaagoubi'), peer('user:2', 'Hamza Amrani')];
const LAST = {};
PEERS.forEach((p, i) => {
  LAST[p.key] = {
    peer_key: p.key, msg_id: 900 + i, sender_key: p.key, ts: NOW - i * 10,
    text: `message from ${p.title}`, media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  };
});
const DIALOGS = PEERS.map((p) => ({
  peer: p,
  dialog: {
    peer_key: p.key, pinned: false, unread: 0, top_message: LAST[p.key].msg_id,
    read_outbox: LAST[p.key].msg_id, read_inbox: LAST[p.key].msg_id,
    folder: 0, order_ts: LAST[p.key].ts,
  },
  last: LAST[p.key],
}));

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
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || 'user:1';
      return json(res, { messages: [LAST[key]], peers: { [key]: PEERS.find((x) => x.key === key) }, read_outbox: 999, read_inbox: 999 });
    }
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
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer]');
    await sleep(600);

    // Open Settings the way a person does, then the shortcuts page.
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    const tab = await page.$('#settings-tab-shortcuts');
    check('Settings has a Keyboard shortcuts section', !!tab);
    // Without the tab the rest of the run reports what is missing rather than
    // dying on a click, so a missing page shows up as failed rows.
    if (tab) {
      await page.click('#settings-tab-shortcuts');
      await sleep(250);
    }

    const panel = await page.evaluate(() => {
      const card = document.querySelector('#settings-panel-shortcuts');
      const rows = Array.from(card?.querySelectorAll('.shortcut-row') || []).map((r) => ({
        keys: Array.from(r.querySelectorAll('kbd')).map((k) => k.textContent.trim()),
        plain: r.querySelector('dt').textContent.trim(),
        what: r.querySelector('dd').textContent.trim(),
      }));
      return { hidden: card?.hidden, rows, selected: document.querySelector('#settings-tab-shortcuts')?.getAttribute('aria-selected') ?? null };
    });
    check('choosing the section selects it', panel.selected === 'true', JSON.stringify(panel.selected));
    check('the page is shown, not just present', panel.hidden === false, JSON.stringify(panel.hidden));
    check('it lists ten shortcuts', panel.rows.length === 10, JSON.stringify(panel.rows.length));
    check('every row says what the keys do', panel.rows.every((r) => r.what.length > 0), JSON.stringify(panel.rows.map((r) => r.what)));
    const labels = panel.rows.map((r) => r.plain);
    check('the list names Ctrl+K, Esc and Enter by their keys',
      labels.some((l) => /Ctrl\s*\+\s*K/.test(l)) && labels.some((l) => l === 'Esc') && labels.some((l) => l === 'Enter'),
      JSON.stringify(labels));

    // Two of the listed keys have to do what the list says, or the page is a
    // promise rather than a description.
    await page.click('#settings-close');
    await sleep(250);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await sleep(350);
    const searchOpen = await page.evaluate(() => !document.querySelector('#overlay').hidden);
    check('Ctrl+K opens the search, as the page says', searchOpen, JSON.stringify(searchOpen));
    await page.keyboard.press('Escape');
    await sleep(300);
    const searchClosed = await page.evaluate(() => document.querySelector('#overlay').hidden);
    check('Esc closes it again, as the page says', searchClosed, JSON.stringify(searchClosed));

    // The descriptions have to meet the contrast the rest of the settings copy
    // meets, and a short window has to be able to reach the last row with the
    // keyboard and with the wheel.
    const contrast = await page.evaluate(() => {
      const dd = document.querySelector('#settings-panel-shortcuts .shortcut-row dd');
      const toRgb = (v) => v.match(/\d+/g).slice(0, 3).map(Number);
      const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
      const card = getComputedStyle(document.querySelector('#settings-panel-shortcuts')).backgroundColor;
      const bg = toRgb(card === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : card);
      const fg = toRgb(getComputedStyle(dd).color);
      const a = lum(fg); const b = lum(bg);
      return Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2));
    });
    check('the descriptions meet the contrast the rest of settings meets', contrast >= 4.5, JSON.stringify(contrast));
    const cueAtFull = await page.evaluate(() => document.querySelector('#shortcut-more').hidden);
    check('at the standard height nothing claims there is more below', cueAtFull === true, JSON.stringify(cueAtFull));

    // Settings was closed for the Ctrl+K check above, so open it again.
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.click('#settings-tab-shortcuts');
    await sleep(250);
    await page.setViewport({ width: 1200, height: 520 });
    await sleep(300);
    const shortStart = await page.evaluate(() => {
      const list = document.querySelector('#settings-panel-shortcuts .shortcut-list');
      return { hidden: Math.round(list.scrollHeight - list.clientHeight), scrollTop: Math.round(list.scrollTop) };
    });
    check('a short window has more rows than it can show, which is what scrolling is for',
      shortStart.hidden > 0 && shortStart.scrollTop === 0, JSON.stringify(shortStart));

    // Keyboard: the list takes focus, and End reaches the last row.
    await page.focus('#shortcut-list');
    await page.keyboard.press('End');
    await sleep(300);
    const afterEnd = await page.evaluate(() => {
      const list = document.querySelector('#settings-panel-shortcuts .shortcut-list');
      const rows = Array.from(list.querySelectorAll('.shortcut-row'));
      const last = rows[rows.length - 1].getBoundingClientRect();
      const lb = list.getBoundingClientRect();
      return { scrollTop: Math.round(list.scrollTop), lastVisible: last.bottom <= lb.bottom + 1, focused: document.activeElement?.id || '' };
    });
    check('the keyboard reaches the last row in a short window',
      afterEnd.focused === 'shortcut-list' && afterEnd.lastVisible && afterEnd.scrollTop > 0, JSON.stringify(afterEnd));

    // The overflow cue is a sentence, not a gradient: it is there while there is
    // something below the fold and gone when the last row is reached.
    // The rows above left the list scrolled to the bottom, where there is
    // nothing below it; start from the top to see the cue.
    await page.evaluate(() => { document.querySelector('#shortcut-list').scrollTop = 0; });
    await sleep(300);
    const cue = await page.evaluate(() => {
      const c = document.querySelector('#shortcut-more');
      return { hidden: c.hidden, text: c.textContent.trim() };
    });
    check('a short window says there are more shortcuts below',
      cue.hidden === false && /More shortcuts below/.test(cue.text), JSON.stringify(cue));
    await page.evaluate(() => { const l = document.querySelector('#shortcut-list'); l.scrollTop = l.scrollHeight; });
    await sleep(300);
    const cueAtEnd = await page.evaluate(() => {
      const c = document.querySelector('#shortcut-more');
      const list = document.querySelector('#shortcut-list');
      const rows = Array.from(list.querySelectorAll('.shortcut-row'));
      const last = rows[rows.length - 1].getBoundingClientRect();
      const lb = list.getBoundingClientRect();
      return { hidden: c.hidden, lastVisible: last.bottom <= lb.bottom + 1 };
    });
    check('at the bottom the cue is gone and the last row is fully visible',
      cueAtEnd.hidden === true && cueAtEnd.lastVisible, JSON.stringify(cueAtEnd));

    // Wheel: the same list scrolls under the wheel.
    await page.evaluate(() => { document.querySelector('#chatlist'); const l = document.querySelector('#settings-panel-shortcuts .shortcut-list'); l.scrollTop = 0; l.focus(); });
    const before = await page.evaluate(() => Math.round(document.querySelector('#settings-panel-shortcuts .shortcut-list').scrollTop));
    await page.mouse.move(600, 300);
    await page.mouse.wheel({ deltaY: 400 });
    await sleep(300);
    const afterWheel = await page.evaluate(() => Math.round(document.querySelector('#settings-panel-shortcuts .shortcut-list').scrollTop));
    check('the wheel scrolls the list too', afterWheel > before, JSON.stringify({ before, afterWheel }));
    await page.setViewport({ width: 1200, height: 900 });
    await sleep(250);

    // The page has to be usable in Arabic too: translated, and mirrored.
    const arabic = await browser.newPage();
    arabic.setDefaultTimeout(8000);
    await arabic.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
    await arabic.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await arabic.waitForSelector('#chatlist .row[data-peer]');
    await sleep(700);
    await arabic.click('#btn-settings');
    await arabic.waitForSelector('#settings[open]');
    await arabic.click('#settings-tab-shortcuts');
    await sleep(300);
    const ar = await arabic.evaluate(() => {
      const card = document.querySelector('#settings-panel-shortcuts');
      const rows = Array.from(card?.querySelectorAll('.shortcut-row') || []);
      const text = (card?.textContent || '');
      return {
        dir: document.documentElement.dir,
        lang: document.documentElement.lang,
        rows: rows.length,
        translatedTitle: text.includes('اختصارات لوحة المفاتيح'),
        stillEnglish: /Search all chats|Start a new line instead of sending/.test(text),
        firstRowWhat: rows[0]?.querySelector('dd')?.textContent?.trim() || '',
      };
    });
    check('in Arabic the page is translated, not left in English',
      ar.translatedTitle && !ar.stillEnglish, JSON.stringify(ar));
    check('in Arabic the page is mirrored right to left', ar.dir === 'rtl' && ar.lang === 'ar', JSON.stringify(ar));
    check('in Arabic the rows are still all there', ar.rows === 10, JSON.stringify(ar.rows));
    await arabic.close();

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length) process.exitCode = 1;
  }
})();
