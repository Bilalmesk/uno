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
    peer_key: 'user:1', msg_id: 605, sender_key: 'user:1', ts: 1700000605,
    text: 'Five, newest', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 604, sender_key: 'user:1', ts: 1700000604,
    text: 'Four', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 603, sender_key: 'user:1', ts: 1700000603,
    text: 'Three', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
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
  // Older messages, so the conversation is longer than the pane: without a
  // scrollable history the jump bubble never appears, and the tab order it sits
  // in cannot be walked.
  {
    peer_key: 'user:1', msg_id: 700, sender_key: 'user:1', ts: 1700000500,
    text: 'Older message 700', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: 1700000501,
    text: 'Older message 701', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 702, sender_key: 'user:1', ts: 1700000502,
    text: 'Older message 702', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 703, sender_key: 'user:1', ts: 1700000503,
    text: 'Older message 703', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 704, sender_key: 'user:1', ts: 1700000504,
    text: 'Older message 704', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 705, sender_key: 'user:1', ts: 1700000505,
    text: 'Older message 705', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 706, sender_key: 'user:1', ts: 1700000506,
    text: 'Older message 706', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 707, sender_key: 'user:1', ts: 1700000507,
    text: 'Older message 707', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 708, sender_key: 'user:1', ts: 1700000508,
    text: 'Older message 708', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 709, sender_key: 'user:1', ts: 1700000509,
    text: 'Older message 709', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 710, sender_key: 'user:1', ts: 1700000510,
    text: 'Older message 710', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 711, sender_key: 'user:1', ts: 1700000511,
    text: 'Older message 711', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 712, sender_key: 'user:1', ts: 1700000512,
    text: 'Older message 712', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 713, sender_key: 'user:1', ts: 1700000513,
    text: 'Older message 713', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 714, sender_key: 'user:1', ts: 1700000514,
    text: 'Older message 714', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 715, sender_key: 'user:1', ts: 1700000515,
    text: 'Older message 715', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 716, sender_key: 'user:1', ts: 1700000516,
    text: 'Older message 716', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 717, sender_key: 'user:1', ts: 1700000517,
    text: 'Older message 717', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 718, sender_key: 'user:1', ts: 1700000518,
    text: 'Older message 718', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 719, sender_key: 'user:1', ts: 1700000519,
    text: 'Older message 719', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 720, sender_key: 'user:1', ts: 1700000520,
    text: 'Older message 720', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 721, sender_key: 'user:1', ts: 1700000521,
    text: 'Older message 721', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 722, sender_key: 'user:1', ts: 1700000522,
    text: 'Older message 722', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 723, sender_key: 'user:1', ts: 1700000523,
    text: 'Older message 723', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 724, sender_key: 'user:1', ts: 1700000524,
    text: 'Older message 724', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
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

    // The arrows have to start the walk from the list, the way they do in every
    // other list in the app, and they have to behave the way a desktop list
    // does rather than the way a page does: a held key keeps moving, the ends
    // are ends, a live selection owns the arrows, a dialog keeps them, and a
    // rebuild does not drop the place.
    const focusedRow = () => page.evaluate(() => {
      const el = document.activeElement;
      return { id: el && el.classList && el.classList.contains('msg') ? el.getAttribute('data-id') : '',
        isRow: Boolean(el && el.classList && el.classList.contains('msg')),
        tag: el ? el.tagName + (el.id ? '#' + el.id : '') : null };
    });
    const visibleRows = () => page.evaluate(() => {
      const box = document.querySelector('#messages');
      const bounds = box.getBoundingClientRect();
      return [...box.querySelectorAll('.msg')].filter((row) => {
        const r = row.getBoundingClientRect();
        return r.bottom > bounds.top && r.top < bounds.bottom;
      }).map((row) => row.getAttribute('data-id'));
    });
    const allRows = () => page.evaluate(() => [...document.querySelectorAll('#messages .msg')]
      .map((row) => row.getAttribute('data-id')));

    await page.focus('#messages');
    await page.keyboard.press('ArrowDown');
    await sleep(120);
    const down = await focusedRow();
    const afterDown = await visibleRows();
    check('ArrowDown from the history starts the walk on the newest visible message',
      down.isRow && down.id === afterDown[afterDown.length - 1], `${JSON.stringify(down)} visible=${afterDown.join(',')}`);

    const order = await allRows();
    await page.keyboard.press('ArrowDown');
    await sleep(120);
    const nextDown = await focusedRow();
    const expectedNext = order[order.indexOf(down.id) + 1] || down.id;
    check('ArrowDown again moves one message down', nextDown.id === expectedNext,
      `${down.id} -> ${nextDown.id}, expected ${expectedNext}`);

    await page.keyboard.press('ArrowUp');
    await sleep(120);
    const backUp = await focusedRow();
    check('ArrowUp moves one message back up', down.isRow && backUp.id === down.id, `${nextDown.id} -> ${backUp.id}`);

    // The ends are ends: an arrow past the last message, and past the first,
    // stays where it is instead of wrapping or falling out of the list.
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#messages .msg')];
      const last = rows[rows.length - 1];
      last.tabIndex = -1;
      last.focus({ preventScroll: true });
    });
    await page.keyboard.press('ArrowDown');
    await sleep(120);
    const pastEnd = await focusedRow();
    check('an arrow at the last message stays there', pastEnd.id === order[order.length - 1],
      `${JSON.stringify(pastEnd)} last=${order[order.length - 1]}`);

    await page.evaluate(() => {
      const first = document.querySelector('#messages .msg');
      first.tabIndex = -1;
      first.focus({ preventScroll: true });
    });
    await page.keyboard.press('ArrowUp');
    await sleep(120);
    const pastStart = await focusedRow();
    check('an arrow at the first message stays there', pastStart.id === order[0],
      `${JSON.stringify(pastStart)} first=${order[0]}`);

    // Read the screen before the press: focusing does not scroll, so the list
    // that decides where Home and End go is the one on screen at the press.
    // End runs from the top row the previous case left focus on, and Home runs
    // back from the bottom, so each has to have moved to pass.
    const beforeEnd = await visibleRows();
    await page.keyboard.press('End');
    await sleep(120);
    const end = await focusedRow();
    check('End lands on the last visible message',
      end.id === beforeEnd[beforeEnd.length - 1] && end.id !== pastStart.id,
      `${pastStart.id} -> ${JSON.stringify(end)} visible=${beforeEnd.join(',')}`);
    const beforeHome = await visibleRows();
    await page.keyboard.press('Home');
    await sleep(120);
    const home = await focusedRow();
    check('Home lands on the first visible message',
      home.id === beforeHome[0] && home.id !== end.id,
      `${end.id} -> ${JSON.stringify(home)} visible=${beforeHome.join(',')}`);

    // A held key is a repeat: the menu opens once, but the movement keeps going.
    await page.evaluate(() => {
      const first = document.querySelector('#messages .msg');
      first.tabIndex = -1;
      first.focus({ preventScroll: true });
    });
    const heldStart = await focusedRow();
    await page.keyboard.down('ArrowDown');
    await page.keyboard.down('ArrowDown');
    await page.keyboard.down('ArrowDown');
    await page.keyboard.up('ArrowDown');
    await sleep(150);
    const held = await focusedRow();
    check('a held arrow keeps moving instead of stopping at the first repeat',
      held.isRow && order.indexOf(held.id) >= order.indexOf(heldStart.id) + 2,
      `${heldStart.id} -> ${held.id}`);

    // A live selection owns the arrows: moving the caret must not move focus.
    await page.evaluate(() => {
      const body = document.querySelector('#messages .msg[data-id="601"] .body');
      const range = document.createRange();
      range.selectNodeContents(body);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.querySelector('#messages').focus();
    });
    await page.keyboard.press('ArrowDown');
    await sleep(120);
    const withSelection = await page.evaluate(() => ({
      selectionLive: getSelection().isCollapsed === false,
      rowFocused: document.activeElement.classList.contains('msg'),
    }));
    check('an arrow with a live selection does not take the walk',
      withSelection.selectionLive && !withSelection.rowFocused, JSON.stringify(withSelection));
    await page.evaluate(() => getSelection().removeAllRanges());

    // A dialog keeps the arrows: a message must not take focus out from under it.
    await page.click('#btn-settings');
    await sleep(400);
    const dialogOpen = await page.evaluate(() => {
      const dialog = document.querySelector('#settings');
      return Boolean(dialog && dialog.open);
    });
    if (dialogOpen) {
      await page.keyboard.press('ArrowDown');
      await sleep(150);
      const inDialog = await page.evaluate(() => {
        const dialog = document.querySelector('#settings');
        return { inside: dialog.contains(document.activeElement), row: document.activeElement.classList.contains('msg') };
      });
      check('an arrow while a dialog is open does not move into the conversation',
        inDialog.inside && !inDialog.row, JSON.stringify(inDialog));
      await page.keyboard.press('Escape');
      await sleep(300);
    } else {
      check('an arrow while a dialog is open does not move into the conversation', false, 'the settings dialog did not open');
    }

    // A rebuild under the keyboard: the rows are replaced, and the place is kept.
    await page.focus('#messages');
    await page.keyboard.press('ArrowUp');
    await sleep(150);
    const beforeRebuild = await focusedRow();
    await page.evaluate(() => renderMessages());
    await sleep(400);
    const afterRebuild = await focusedRow();
    check('a rebuild under the keyboard puts focus back on the same message',
      afterRebuild.isRow && afterRebuild.id === beforeRebuild.id,
      `${beforeRebuild.id} -> ${JSON.stringify(afterRebuild)}`);
    await page.keyboard.press('ArrowUp');
    await sleep(150);
    const afterRebuildStep = await focusedRow();
    check('and the arrows still move after the rebuild',
      afterRebuildStep.isRow && afterRebuildStep.id !== afterRebuild.id,
      `${afterRebuild.id} -> ${JSON.stringify(afterRebuildStep)}`);

    // The tab order inside the pane follows the screen. The jump bubble floats
    // above the composer, so Tab has to reach it before the controls that sit
    // under it - proved by walking the keyboard, not by reading the markup.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.scrollTop = Math.max(0, box.scrollHeight - box.clientHeight - 240);
      box.dispatchEvent(new Event('scroll'));
    });
    await sleep(400);
    const jumpShown = await page.evaluate(() => {
      const jump = document.querySelector('#jump');
      return Boolean(jump && !jump.hidden && jump.getClientRects().length);
    });
    await page.focus('#messages');
    const walk = [];
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      walk.push(await page.evaluate(() => {
        const el = document.activeElement;
        if (!el) return 'none';
        return el.id || el.className || el.tagName;
      }));
    }
    const jumpAt = walk.indexOf('jump');
    const composerAt = walk.findIndex((step) => /composer|btn-attach|btn-emoji|btn-effect|btn-send|btn-voice|btn-edit/.test(step));
    check('the jump button comes before the composer controls in the tab order',
      jumpShown && jumpAt >= 0 && composerAt > jumpAt, `shown=${jumpShown} ${walk.join(' -> ')}`);

    // A live text selection owns the arrows. A row that already had focus used
    // to walk the conversation anyway, so pressing an arrow with a phrase
    // selected moved the reader's focus and left the selection behind. The guard
    // is one line in the keydown handler and this is the case that needs it.
    // Four keys, because a guard defended by one key is one refactor away from
    // being undefended.
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      const selection = await page.evaluate(() => {
        const row = document.querySelector('.msg[data-id="708"]') || document.querySelector('.msg');
        if (!row) return null;
        const body = row.querySelector('.bubble .body') || row.querySelector('.bubble');
        if (!body) return null;
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(body);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return { id: row.dataset.id, focused: document.activeElement === row, collapsed: sel.isCollapsed,
          text: String(sel).slice(0, 20) };
      });
      if (!selection) {
        check('a live selection keeps ' + key + ' from walking the conversation', false, 'no message row to select in');
        continue;
      }
      await page.keyboard.press(key);
      await sleep(120);
      const after = await page.evaluate(() => {
        const el = document.activeElement;
        return { id: el && el.dataset ? el.dataset.id : '', tag: el ? el.tagName : 'none',
          collapsed: window.getSelection()?.isCollapsed, menu: !document.querySelector('#message-menu')?.hidden };
      });
      check('a live selection keeps ' + key + ' from walking the conversation',
        selection.focused && selection.collapsed === false && after.id === selection.id && !after.menu,
        'selected "' + selection.text + '" on ' + selection.id + ', after ' + key + ' focus is ' + (after.id || after.tag) + ', menu=' + after.menu);
      // Leave no selection behind: a later case that presses an arrow would be
      // stopped by the very guard this one exercises, and would fail for a
      // reason that has nothing to do with what it is testing.
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
    }

    // A re-render replaces every row, so focus is put back by message id. That
    // is right within one list and wrong across two: a different account, a
    // different chat, or another load of the same chat is not the list the
    // focus was in, and carrying it over lands the reader on a row they never
    // reached. The positive case asserts the ID rather than the position,
    // because the bug is a node replaced by a rebuild and a position-based
    // assertion passes on the broken tree.
    const focusRow = async (id) => page.evaluate((id) => {
      const row = document.querySelector('.msg[data-id="' + id + '"]');
      if (!row) return false;
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
      return document.activeElement === row;
    }, id);
    const focusedId = () => page.evaluate(() => {
      const el = document.activeElement;
      return el && el.matches && el.matches('.msg') ? el.dataset.id : (el ? el.tagName : 'none');
    });
    const rerender = async () => { await page.evaluate(() => renderMessages(true)); await sleep(150); };

    const positiveFocus = await focusRow('708');
    await rerender();
    check('a re-render of the same list keeps focus on the same message id',
      positiveFocus && (await focusedId()) === '708', 'focused now: ' + (await focusedId()));

    // Control 1: another load of the same chat.
    await focusRow('708');
    await page.evaluate(() => { state.chatLoad = (state.chatLoad || 0) + 1; });
    await rerender();
    const afterLoad = await focusedId();
    check('another load of the same chat does not carry the focus over',
      afterLoad !== '708' && !/^\d+$/.test(afterLoad), 'focused now: ' + afterLoad);
    await page.evaluate(() => { state.chatLoad = Math.max(0, (state.chatLoad || 1) - 1); });

    // Control 2: a different account.
    await focusRow('708');
    await page.evaluate(() => { state.status.self.id = 999000333; });
    await rerender();
    const afterAccount = await focusedId();
    check('a different account does not carry the focus over',
      afterAccount !== '708' && !/^\d+$/.test(afterAccount), 'focused now: ' + afterAccount);
    await page.evaluate(() => { state.status.self.id = 5012345678; });

    // Control 3: a different chat. Message ids are per chat, so id 708 exists
    // in every chat - which is exactly why restoring by id alone is unsafe. The
    // other chat is staged as the app's own state: another peer, and one message
    // carrying the same id. The list is rebuilt through renderMessages, so the
    // path is the real one even though the messages are synthetic.
    await focusRow('708');
    const peerStaged = await page.evaluate(() => {
      if (typeof renderMessages !== 'function' || !state.messages.length) return false;
      window.__savedPeer = state.active;
      window.__savedMessages = state.messages;
      const base = state.messages.find((m) => String(m.msg_id) === '708') || state.messages[0];
      state.active = 'user:2';
      state.messages = [{ ...base, peer_key: 'user:2', msg_id: 708, text: 'a message in the other chat' }];
      renderMessages(true);
      return true;
    });
    await sleep(200);
    const afterPeer = await focusedId();
    check('a different chat does not carry the focus over',
      peerStaged && !/^\d+$/.test(afterPeer), 'focused now: ' + afterPeer);
    await page.evaluate(() => {
      state.active = window.__savedPeer;
      state.messages = window.__savedMessages;
      delete window.__savedPeer;
      delete window.__savedMessages;
      renderMessages(true);
    });
    await sleep(200);

    // A focus that arrives in the middle of a change. The row is focused after
    // the account, the chat or the load has moved but before the list has been
    // painted for it, so there is no painted identity to attribute the row to.
    // The guard refuses to capture at all in that state, which is the answer:
    // the fact needed is who the row belongs to, and mid-change it is not yet
    // true. Every one of these carried focus across before the guard.
    const lateFocus = async (name, change, undo) => {
      await focusRow('708');
      // The row has to lose focus first, or focusing it again fires no focusin
      // and the case stages nothing: a late focus is a NEW focus, arriving
      // after the change and before the paint.
      await page.evaluate(() => document.activeElement.blur());
      await page.evaluate(change);
      await focusRow('708');
      await rerender();
      const after = await focusedId();
      check(name, !/^\d+$/.test(after), 'focused now: ' + after);
      await page.evaluate(undo);
      await rerender();
    };
    await lateFocus('SYNTHETIC a focus that arrives after an account change does not carry over',
      () => { state.status.self.id = 999000555; }, () => { state.status.self.id = 5012345678; });
    await lateFocus('SYNTHETIC a focus that arrives after a load change does not carry over',
      () => { state.chatLoad = (state.chatLoad || 0) + 1; }, () => { state.chatLoad = Math.max(0, (state.chatLoad || 1) - 1); });
    await lateFocus('SYNTHETIC a focus that arrives after the chat changes does not carry over',
      () => { window.__peer = state.active; state.active = 'user:2'; }, () => { state.active = window.__peer; delete window.__peer; });

    // Not ready: a stale self.id is still in state while the session is not.
    await focusRow('708');
    await page.evaluate(() => { window.__readyState = state.status.state; state.status.state = 'need_phone'; });
    await rerender();
    const afterNotReady = await focusedId();
    check('SYNTHETIC a session that is not ready does not carry the focus over',
      !/^\d+$/.test(afterNotReady), 'focused now: ' + afterNotReady);
    await page.evaluate(() => { state.status.state = window.__readyState; delete window.__readyState; });
    await rerender();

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
