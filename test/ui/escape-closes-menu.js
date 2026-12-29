// Escape closes an open context menu wherever the keyboard is.
//
// A menu opens with its first item focused, so Escape usually reaches the menu's
// own keydown. But a repaint can take the focused item away while the menu stays
// open - the row it belongs to is redrawn, a photo finishes loading, a message
// arrives - and then focus is on the body and the menu hears nothing. The menu
// stays up and takes the next click meant for whatever is under it. That is the
// case this harness constructs: open the menu, move the focus out of it the way a
// repaint does, press Escape, and require the menu to be gone.
//
//   node test/ui/escape-closes-menu.js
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


const menuState = (page) => page.evaluate(() => {
  const msg = document.querySelector('#message-menu');
  const row = document.querySelector('#chat-row-menu');
  return {
    msgOpen: msg ? !msg.hidden : null,
    rowOpen: row ? !row.hidden : null,
    focusInMenu: !!((msg && msg.contains(document.activeElement)) || (row && row.contains(document.activeElement))),
    active: document.activeElement ? document.activeElement.tagName : null,
  };
});

const blurToBody = (page) => page.evaluate(() => {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
});

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  const { server } = serve('accept');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.accept().catch(() => {}));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.msg[data-id="601"] .body', { timeout: 20000 });
    const box = await page.$eval('.msg[data-id="601"] .body', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });

    await page.mouse.click(box.x, box.y, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#message-menu').hidden, { timeout: 5000 }).catch(() => {});
    const opened = await menuState(page);
    check('a right-click opens the message menu with the keyboard in it', opened.msgOpen && opened.focusInMenu, JSON.stringify(opened));
    await page.keyboard.press('Escape');
    await sleep(150);
    const closed = await menuState(page);
    check('Escape closes the menu that holds the keyboard', closed.msgOpen === false, JSON.stringify(closed));

    await page.mouse.click(box.x, box.y, { button: 'right' });
    await page.waitForFunction(() => !document.querySelector('#message-menu').hidden, { timeout: 5000 }).catch(() => {});
    await blurToBody(page);
    const deaf = await menuState(page);
    check('the menu is still open with the focus out of it', deaf.msgOpen === true && deaf.focusInMenu === false, JSON.stringify(deaf));
    await page.keyboard.press('Escape');
    await sleep(150);
    const afterDeaf = await menuState(page);
    check('Escape closes an open menu even when the focus is not in it', afterDeaf.msgOpen === false, JSON.stringify(afterDeaf));

    // A separate fresh document: no message menu can consume the first click.
    const chatPage = await browser.newPage();
    chatPage.on('pageerror', e => errors.push(String(e)));
    try {
      await chatPage.goto(`http://127.0.0.1:${server.address().port}/#peer=user:1`, {waitUntil:'domcontentloaded'});
      const row = '#chatlist .row[data-peer="user:1"]';
      await chatPage.waitForSelector(row,{visible:true,timeout:20000});
      const openChat = async () => {
        await chatPage.click(row,{button:'right'});
        await chatPage.waitForFunction(() => !document.querySelector('#chat-row-menu').hidden &&
          document.querySelector('#chat-row-menu').contains(document.activeElement),{timeout:5000});
      };
      const state = () => chatPage.evaluate(() => {
        const menu = document.querySelector('#chat-row-menu');
        const row = document.querySelector('#chatlist .row[data-peer="user:1"]');
        return {open:!menu.hidden, actions:menu.querySelectorAll('[data-chat-action]').length,
          focusIn:menu.contains(document.activeElement), expanded:row.getAttribute('aria-expanded'),
          focusedRow:document.activeElement===row};
      });
      await openChat();
      let st=await state();
      check('chat row trusted menu open and focused',st.open&&st.focusIn&&st.actions>0&&st.expanded==='true',JSON.stringify(st));
      await chatPage.keyboard.press('Escape');
      await sleep(100);
      st=await state();
      check('chat row ordinary Escape closes and restores focus',!st.open&&st.focusedRow&&st.expanded===null,JSON.stringify(st));
      await openChat();
      await blurToBody(chatPage);
      st=await state();
      check('chat row remains open after blur',st.open&&!st.focusIn&&st.expanded==='true',JSON.stringify(st));
      // Synthetic events exercise the admission gates only. The final Escape is trusted.
      const ignored=await chatPage.evaluate(() => {
        const first=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
        first.preventDefault();
        document.body.dispatchEvent(first);
        const prevented=!document.querySelector('#chat-row-menu').hidden;
        const second=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true,isComposing:true});
        document.body.dispatchEvent(second);
        return {prevented,composing:!document.querySelector('#chat-row-menu').hidden};
      });
      check('chat row ignores consumed and composing Escape',ignored.prevented&&ignored.composing,JSON.stringify(ignored));
      await chatPage.keyboard.press('Escape');
      await sleep(120);
      st=await state();
      check('chat row blurred Escape closes and restores focus',!st.open&&st.focusedRow&&st.expanded===null,JSON.stringify(st));
    } finally {
      await chatPage.close();
    }

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await page.close();
    server.close();
  }
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
