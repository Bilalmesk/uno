// A media message's caption is its text, so clearing it is an edit - and the
// thing that must not happen is the photo going with it. Two cases: Telegram
// accepts the clear and the bubble keeps its media with no caption, or Telegram
// refuses it and the reader is told the caption could not be cleared rather than
// being shown a success that did not happen.
//
//   node test/ui/caption-clear.js
//
// Self-contained: it serves web/static and its own fixture, so no stub and no
// fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const NOW = Math.floor(Date.UTC(2026, 11, 18, 9, 14) / 1000);
const MEDIA = { duration: 7, size: 900 };
const CAPTIONED = {
  peer_key: 'user:1', msg_id: 601, sender_key: 'user:1', ts: NOW, media_kind: 'voice',
  media_json: JSON.stringify(MEDIA), text: 'listen to this', out: true, reply_to: 0, edit_ts: 0, reactions: '',
};

function serve(behaviour) {
  const json = (res, obj, code = 200) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const edits = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 601, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: CAPTIONED.ts }, last: CAPTIONED }] });
    }
    if (p === '/api/messages') {
      return json(res, { messages: [CAPTIONED], peers: { 'user:1': PEER }, read_outbox: 0, read_inbox: 0 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (p === '/api/edit' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        edits.push(JSON.parse(body || '{}'));
        if (behaviour === 'refuse') {
          // What the core answers when Telegram says MESSAGE_EMPTY.
          return json(res, { error: 'message is empty' }, 400);
        }
        return json(res, { message: { ...CAPTIONED, text: '', edit_ts: NOW + 60 } });
      });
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
  return { server, edits };
}

async function openEdit(page) {
  await page.waitForSelector('.msg .msg-more', { timeout: 20000 });
  await page.click('.msg .msg-more');
  await page.waitForSelector('#message-menu [data-message-menu-action="edit"]', { timeout: 10000 });
  await page.click('#message-menu [data-message-menu-action="edit"]');
  await page.waitForSelector('#edit-bar:not([hidden])', { timeout: 10000 });
}

async function clearComposer(page) {
  await page.click('#composer');
  await page.evaluate(() => {
    const box = document.querySelector('#composer');
    box.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.keyboard.press('Enter');
}

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });

  // Case one: Telegram accepts the clear.
  {
    const { server, edits } = serve('accept');
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.msg .body', { timeout: 20000 });
      check('the fixture draws a caption on a media message',
        (await page.$eval('.msg .body', (el) => el.textContent.trim())) === 'listen to this');

      await openEdit(page);
      check('editing a media message puts its caption in the composer',
        (await page.$eval('#composer', (el) => el.value)) === 'listen to this');

      await clearComposer(page);
      // Wait for the state rather than for a duration: a slow runner must not be
      // able to change the answer. The timeout is caught so a failure still
      // comes out as rows below instead of as a thrown exception.
      await page.waitForFunction(() => {
        const row = document.querySelector('.msg[data-id="601"]');
        const body = row?.querySelector('.body');
        return !!row && (!body || body.textContent.trim() === '');
      }, { timeout: 5000 }).catch(() => {});
      check('the clear sends an empty text for that message',
        edits.length === 1 && edits[0].text === '' && edits[0].id === 601 && edits[0].peer === 'user:1',
        JSON.stringify(edits));

      const after = await page.evaluate(() => {
        const row = document.querySelector('.msg[data-id="601"]');
        const body = row?.querySelector('.body');
        return { caption: body ? body.textContent.trim() : null, media: !!row?.querySelector('.voice, .audio, audio'), row: !!row };
      });
      check('the bubble keeps its media after the caption is cleared', after.media, JSON.stringify(after));
      check('the bubble has no caption left', after.caption === '' || after.caption === null, JSON.stringify(after));
      check('no page errors (clear accepted)', errors.length === 0, errors.join(' | '));
    } finally {
      await page.close();
      server.close();
    }
  }

  // Case two: Telegram refuses it. The caption stays and the reader is told.
  {
    const { server, edits } = serve('refuse');
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.msg .body', { timeout: 20000 });
      await openEdit(page);
      await clearComposer(page);
      await page.waitForFunction(() => Array.from(document.querySelectorAll('#toasts .toast'))
        .some((el) => /could not be cleared/i.test(el.textContent)), { timeout: 10000 }).catch(() => {});
      const state = await page.evaluate(() => {
        const row = document.querySelector('.msg[data-id="601"]');
        const body = row?.querySelector('.body');
        return {
          toasts: Array.from(document.querySelectorAll('#toasts .toast')).map((el) => el.textContent),
          caption: body ? body.textContent.trim() : null,
          editing: !document.querySelector('#edit-bar')?.hidden,
          media: !!row?.querySelector('.voice, .audio, audio'),
        };
      });
      check('a refused clear is not reported as success', edits.length === 1 && edits[0].text === '', JSON.stringify(edits));
      check('a refused clear says the caption could not be cleared', state.toasts.some((text) => /could not be cleared/i.test(text)), JSON.stringify(state));
      check('a refused clear does not also claim the edit worked', !state.toasts.includes('Edited'), JSON.stringify(state));
      check('a refused clear leaves the caption on the message', state.caption === 'listen to this', JSON.stringify(state));
      check('a refused clear keeps the media', state.media, JSON.stringify(state));
      check('no page errors (clear refused)', errors.length === 0, errors.join(' | '));
    } finally {
      await page.close();
      server.close();
    }
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
