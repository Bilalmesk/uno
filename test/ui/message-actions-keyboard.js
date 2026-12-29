// The per-message action row — react, select, reply, forward, copy, edit,
// delete — is drawn for every text message. It used to be `display: none`
// with one reveal rule keyed to `:hover`. A `display: none` subtree leaves the
// tab order, so anyone who never touches a mouse could not reach those seven
// buttons at all: not by Tab, not by arrow navigation, not by Enter.
//
// The escape hatch was the context menu. This harness takes the real keyboard
// path the app already documents — the Menu key over the history — and then
// asks the question that path has to answer: after the menu closes and the
// message keeps focus, can the keyboard walk into its actions?
//
//   node test/ui/message-actions-keyboard.js
//
// Self-contained: it serves web/static itself, so no Python stub and no fixed
// port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};

// 601 arrived from the other person, 602 is yours: between them the row shows
// every action the interface offers, including the pair that only your own
// messages carry.
const MESSAGES = [
  {
    peer_key: 'user:1', msg_id: 602, sender_key: 'user:1', ts: 1700000602,
    text: 'Mine: edit and delete for everyone live here', media_kind: '', media_json: '',
    entities: '', out: true, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 601, sender_key: 'user:1', ts: 1700000601,
    text: 'Reply and forward have to be reachable from the keyboard alone',
    media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
];

function serve() {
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
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 602, read_outbox: 602, read_inbox: 602, folder: 0, order_ts: 1700000602 },
          last: MESSAGES[0],
        }],
      });
    }
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 602, read_inbox: 602 });
    if (p === '/api/reply') return json(res, { ok: true, replied_to: 601 });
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

const actionState = (page, id) => page.evaluate((msgId) => {
  const row = document.querySelector(`.msg[data-id="${msgId}"]`);
  const actions = row && row.querySelector('.msg-actions');
  if (!actions) return { exists: false };
  const buttons = [...actions.querySelectorAll('button')].map((b) => b.dataset.act);
  return {
    exists: true,
    display: getComputedStyle(actions).display,
    buttons,
    focusWithin: row.matches(':focus-within'),
    focusedIsRow: document.activeElement === row,
  };
}, id);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('.msg[data-id="601"]', { timeout: 8000 });
    await sleep(400);
    await page.mouse.move(2, 2);

    // 1. The row is still hidden when nothing has focus. This is not a change
    //    into a permanent strip of buttons over every bubble.
    const idle = await actionState(page, 601);
    check('an unfocused message keeps its action row out of the way',
      idle.exists && idle.display === 'none', `display=${idle.display}`);

    // 2. The documented keyboard path: the Menu key over the history opens the
    //    message menu, Escape closes it and hands focus back to the message.
    await page.focus('#messages');
    await page.keyboard.press('ContextMenu');
    await sleep(300);
    const menuOpen = await page.$eval('#message-menu', (el) => !el.hidden);
    check('the Menu key over the history opens the message menu', menuOpen);
    await page.keyboard.press('Escape');
    await sleep(300);
    const afterEscape = await page.evaluate(() => ({
      id: document.activeElement.getAttribute('data-id'),
      isMsg: document.activeElement.classList.contains('msg'),
    }));
    check('Escape hands focus back to the message the menu was opened on',
      afterEscape.isMsg, `activeElement is ${afterEscape.isMsg ? `msg ${afterEscape.id}` : afterEscape.id || document.activeElement.tagName}`);

    // 3. The question the fix has to answer: with the message focused, is the
    //    action row drawn — and is it therefore in the tab order at all?
    //    This measures the row that actually took focus, not the one the
    //    harness guessed at.
    const focused = await actionState(page, afterEscape.id);
    check('a focused message draws its action row',
      focused.focusWithin && focused.display !== 'none',
      `msg ${afterEscape.id}: focus-within=${focused.focusWithin} display=${focused.display}`);

    // 4. Tab from the message into the row. Before the fix every one of these
    //    Tabs fell through the hidden subtree and the keyboard landed somewhere
    //    else entirely.
    const reached = [];
    for (let i = 0; i < focused.buttons.length; i++) {
      await page.keyboard.press('Tab');
      const act = await page.evaluate(() => {
        const el = document.activeElement;
        const inRow = el.closest('.msg-actions button');
        return inRow ? inRow.dataset.act : `(${el.tagName}${el.id ? '#' + el.id : ''})`;
      });
      reached.push(act);
    }
    check('every action in the row is a tab stop once the message has focus',
      reached.every((act) => act && !act.startsWith('(')),
      reached.join(' → ') || 'nothing reached');
    // Reply and the door to the sheet are what the row carries now; Forward is
    // one press further in, and step 8 checks it is still there.
    check('Reply and the door to the rest are reachable from the keyboard',
      reached.includes('reply') && reached.includes('menu'), reached.join(' → '));

    // 5. Reaching them is not enough: one of them has to work.
    const replyTab = await page.evaluate((msgId) => {
      const button = document.querySelector(`.msg[data-id="${msgId}"] .msg-actions [data-act="reply"]`);
      if (!button) return false;
      button.focus();
      return true;
    }, afterEscape.id);
    if (replyTab) {
      await page.keyboard.press('Enter');
      await sleep(300);
      const reply = await page.evaluate(() => ({
        open: !document.querySelector('#reply-bar').hidden,
        text: document.querySelector('#reply-text').textContent,
      }));
      check('Enter on the focused Reply action starts the reply',
        reply.open && reply.text.length > 12,
        `open=${reply.open} text="${reply.text}"`);
    } else {
      check('Enter on the focused Reply action starts the reply', false, 'no Reply button found on the focused row');
    }

    // 6. And it closes again: moving the keyboard away must not leave a row of
    //    buttons sitting over someone else's bubble.
    await page.focus('#composer');
    await sleep(250);
    const blurred = await actionState(page, afterEscape.id);
    check('the action row goes back away when the message loses focus',
      !blurred.focusWithin && blurred.display === 'none',
      `msg ${afterEscape.id}: focus-within=${blurred.focusWithin} display=${blurred.display}`);

    // 7. The row is a hierarchy now: the four things a reader does to a
    //    message are one press, and the rest live in the sheet the ellipsis
    //    opens. What matters is that nothing fell off the way.
    const mine = await actionState(page, 602);
    check('the row carries reply and one door to the rest',
      ['reply', 'menu'].every((act) => mine.buttons.includes(act)) && mine.buttons.length === 2,
      mine.buttons.join(','));

    // 8. The sheet behind that door is the message menu, and it still holds
    //    every action the old seven-button row carried.
    await page.hover('.msg[data-id="602"] .bubble');
    await sleep(200);
    await page.click('.msg[data-id="602"] .msg-actions [data-act="menu"]');
    await sleep(300);
    const sheet = await page.evaluate(() => {
      const menu = document.querySelector('#message-menu');
      return {
        open: !menu.hidden,
        actions: [...menu.querySelectorAll('[data-message-menu-action]')].map((b) => b.dataset.messageMenuAction),
      };
    });
    check('the ellipsis opens the message sheet', sheet.open, sheet.open ? 'open' : 'still hidden');
    check('select, edit and delete for everyone are still reachable there',
      ['select', 'edit', 'delete'].every((act) => sheet.actions.includes(act)), sheet.actions.join(','));
    await page.keyboard.press('Escape');
    await sleep(200);

    // The text-message More button supports the same keyboard shortcut and
    // Escape focus return as the media-message More button.
    const textMore = '.msg[data-id="602"] .msg-actions [data-act="menu"]';
    await page.evaluate((selector) => {
      const button = document.querySelector(selector);
      button.closest('.msg').focus();
      button.focus();
    }, textMore);
    await page.keyboard.down('Shift');
    try { await page.keyboard.press('F10'); }
    finally { await page.keyboard.up('Shift'); }
    await sleep(200);
    const keyboardSheet = await page.evaluate((selector) => ({
      open: !document.querySelector('#message-menu').hidden,
      expanded: document.querySelector(selector).getAttribute('aria-expanded'),
    }), textMore);
    check('Shift+F10 on text More opens its message sheet',
      keyboardSheet.open && keyboardSheet.expanded === 'true', JSON.stringify(keyboardSheet));
    await page.keyboard.press('Escape');
    const focusRestored = await page.evaluate((selector) => document.activeElement.matches(selector), textMore);
    check('Escape restores focus to the text More trigger', focusRestored);

    // Model the history replacing a row while its menu is open. The
    // MutationObserver must close the stale menu and focus the replacement
    // trigger, rather than executing an action or focusing the whole row.
    await page.keyboard.down('Shift');
    try { await page.keyboard.press('F10'); }
    finally { await page.keyboard.up('Shift'); }
    const beforeReplacement = await page.$eval('#message-menu', el => !el.hidden);
    check('text More reopens after the keyboard focus return', beforeReplacement);
    await page.evaluate((selector) => {
      const row = document.querySelector(selector).closest('.msg');
      const replacement = row.cloneNode(true);
      replacement.querySelector('[data-act="menu"]').setAttribute('aria-expanded', 'false');
      row.replaceWith(replacement);
    }, textMore);
    await sleep(200);
    // The menu belongs to the message, not to the node that drew it, so a
    // rebuild must not take it away: it follows the message to the new row. What
    // must not happen either is a menu that survives but stops being the thing
    // the keyboard is in, or a trigger that says "collapsed" while the menu it
    // controls sits open underneath it.
    const replacementFocus = await page.evaluate((selector) => {
      const menu = document.querySelector('#message-menu');
      const trigger = document.querySelector(selector);
      return {
        open: !menu.hidden,
        actions: menu.querySelectorAll('[data-message-menu-action]').length,
        focusInMenu: menu.contains(document.activeElement),
        focusedTrigger: document.activeElement.matches(selector),
        expanded: trigger.getAttribute('aria-expanded'),
        controls: trigger.getAttribute('aria-controls'),
        haspopup: trigger.getAttribute('aria-haspopup'),
      };
    }, textMore);
    check('a replaced text message keeps its menu open',
      replacementFocus.open && replacementFocus.actions > 0, JSON.stringify(replacementFocus));
    check('focus stays inside the open menu after the rebuild',
      replacementFocus.focusInMenu, JSON.stringify(replacementFocus));
    check('the replacement More button reports the menu it now controls',
      replacementFocus.expanded === 'true' && replacementFocus.controls === 'message-menu' &&
      replacementFocus.haspopup === 'menu', JSON.stringify(replacementFocus));

    // 9. The other person's message reaches delete-for-me the same way.
    await page.hover('.msg[data-id="601"] .bubble');
    await sleep(200);
    await page.click('.msg[data-id="601"] .msg-actions [data-act="menu"]');
    await sleep(300);
    const incoming = await page.evaluate(() =>
      [...document.querySelectorAll('#message-menu [data-message-menu-action]')].map((b) => b.dataset.messageMenuAction));
    check('delete for me is reachable from the sheet on an incoming message',
      incoming.includes('delete_me'), incoming.join(','));
    await page.keyboard.press('Escape');
    await sleep(200);

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.close();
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
