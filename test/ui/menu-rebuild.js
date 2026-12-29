// An open message menu belongs to the message, not to the DOM node that happened
// to draw it. A refresh, a photo finishing, a message arriving or a scroll
// settling replaces row nodes while a menu can be open, and the app used to
// treat "this node is gone" as "this message is gone": the menu either refused
// to open (the handler found a detached row) or closed itself a few milliseconds
// after it appeared. Both read to the reader as the app ignoring a right-click.
//
// The case constructs the rebuild deliberately instead of waiting for one: open
// the menu on a message, replace its row with a fresh node, and require the menu
// to still be open and still anchored to the row that is now on screen. This
// fails on main before the fix, which is the point - it is the evidence that the
// fault was real.
//
//   node test/ui/menu-rebuild.js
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

const SECOND = {
  peer_key: 'user:1', msg_id: 602, sender_key: 'user:1', ts: NOW + 60, media_kind: '',
  media_json: '{}', text: 'a second message', out: true, reply_to: 0, edit_ts: 0, reactions: '',
};

const THIRD = {
  peer_key: 'user:1', msg_id: 603, sender_key: 'user:1', ts: NOW + 120, media_kind: '',
  media_json: '{}', text: 'a third message', out: true, reply_to: 0, edit_ts: 0, reactions: '',
};

function serve(behaviour) {
  const streams = [];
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
      return json(res, { messages: [CAPTIONED, SECOND, THIRD], peers: { 'user:1': PEER }, read_outbox: 0, read_inbox: 0 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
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
  return { server, edits, streams };
}


async function openMenuAtBody(page, id = 601) {
  await page.waitForSelector(`.msg[data-id="${id}"] .body`, { timeout: 20000 });
  const box = await page.$eval(`.msg[data-id="${id}"] .body`, (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(box.x, box.y, { button: 'right' });
  await page.waitForFunction(() => {
    const menu = document.querySelector('#message-menu');
    return !!menu && !menu.hidden && !!menu.querySelector('[data-message-menu-action]');
  }, { timeout: 5000 }).catch(() => {});
  return box;
}

const menuState = (page) => page.evaluate(() => {
  const menu = document.querySelector('#message-menu');
  const row = document.querySelector('.msg[data-id="601"]');
  if (!menu || !row) return { menu: !!menu, row: !!row };
  const m = menu.getBoundingClientRect(), r = row.getBoundingClientRect();
  const overlapX = Math.min(m.right, r.right) - Math.max(m.left, r.left);
  const overlapY = Math.min(m.bottom, r.bottom) - Math.max(m.top, r.top);
  return {
    menu: true, row: true, hidden: menu.hidden,
    actions: menu.querySelectorAll('[data-message-menu-action]').length,
    anchorX: Math.round(m.left), anchorY: Math.round(m.top),
    rowTop: Math.round(r.top), rowBottom: Math.round(r.bottom),
    withinRow: overlapX > 0 && overlapY > -8,
  };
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

  const { server, streams } = serve('accept');
  const deletes = [];
  server.on('request', req => {
    if (req.method === 'POST' && req.url === '/api/delete') deletes.push(req.url);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await openMenuAtBody(page);

    const opened = await menuState(page);
    check('a right-click on the message opens its menu',
      !opened.hidden && opened.actions > 0, JSON.stringify(opened));

    // The rebuild: the row node for the same message is replaced with a fresh
    // one, which is exactly what a refresh does. The message has not changed.
    await page.evaluate(() => {
      const old = document.querySelector('.msg[data-id="601"]');
      const fresh = old.cloneNode(true);
      old.replaceWith(fresh);
    });
    await sleep(200);

    const after = await menuState(page);
    check('the menu is still open after its row is replaced', after.hidden === false, JSON.stringify(after));
    check('the menu still offers its actions after the row is replaced',
      after.actions > 0, JSON.stringify(after));
    check('the menu is anchored to the row that is now on screen',
      after.withinRow === true, JSON.stringify(after));

    // And the replacement row still opens a menu of its own: the app must not
    // have gone deaf to the message just because its node is new.
    await page.keyboard.press('Escape');
    await sleep(80);
    await openMenuAtBody(page);
    const again = await menuState(page);
    check('the replacement row opens the menu again',
      !again.hidden && again.actions > 0, JSON.stringify(again));

    // Re-anchoring means the menu now outlives its row, so what still ends it
    // has to be tested or the fix has traded a menu that dies too easily for one
    // that outlives its message.
    //
    // Case: the row leaves the list for a reason that is not a rebuild. The
    // message still exists in the app's state, but there is nothing on screen to
    // anchor to, so the menu closes rather than sitting over whatever row takes
    // that place.
    await page.keyboard.press('Escape');
    await sleep(80);
    await openMenuAtBody(page, 602);
    await page.evaluate(() => { document.querySelector('.msg[data-id="602"]').remove(); });
    await sleep(200);
    const dropped = await page.evaluate(() => {
      const menu = document.querySelector('#message-menu');
      return { hidden: menu ? menu.hidden : null, actions: menu ? menu.querySelectorAll('[data-message-menu-action]').length : 0 };
    });
    check('the menu closes when its row leaves the list', dropped.hidden === true, JSON.stringify(dropped));

    // Case: the message is deleted somewhere else and the deletion arrives on
    // the stream, with the menu open and nothing else touching it. This is the
    // real path - a message deleted on his phone while the menu sits open on his
    // PC - and the one a re-anchor could get wrong by holding on to a row that no
    // longer has a message behind it.
    await openMenuAtBody(page, 603);
    const streamed = await page.evaluate(() => ({ before: document.querySelectorAll('#messages .msg[data-id="603"]').length }));
    streams[0].write('event: delete\ndata: ' + JSON.stringify({ ids: [603], peer_key: 'user:1' }) + '\n\n');
    await sleep(500);
    const afterStream = await page.evaluate(() => {
      const menu = document.querySelector('#message-menu');
      return {
        hidden: menu ? menu.hidden : null,
        row: !!document.querySelector('#messages .msg[data-id="603"]'),
      };
    });
    check('the menu closes when the deletion arrives on the stream',
      streamed.before === 1 && afterStream.hidden === true, JSON.stringify({ ...streamed, ...afterStream }));

    // Case: the message is deleted while its menu is open. That is the one loss
    // that must stay, and it is driven through the app's own delete action.
    await openMenuAtBody(page);
    const del = await page.evaluate(() => {
      const button = document.querySelector('#message-menu [data-message-menu-action^="delete"]');
      return button ? button.dataset.messageMenuAction : null;
    });
    check('the open menu offers a delete action to drive', !!del, String(del));
    if (del) {
      await page.click(`#message-menu [data-message-menu-action="${del}"]`);
      await page.waitForSelector('#action-confirm[open]');
      check('no delete before approval', deletes.length === 0, String(deletes.length));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !confirmingAction);
      check('cancel leaves the row and sends nothing', deletes.length === 0 &&
        !!await page.$('#messages .msg[data-id="601"]'), String(deletes.length));
      await openMenuAtBody(page);
      await page.click(`#message-menu [data-message-menu-action="${del}"]`);
      await page.click('#action-confirm[open] #action-confirm-approve');
      await page.waitForSelector('#messages .msg[data-id="601"]', { hidden: true });
      check('one delete after approval', deletes.length === 1, String(deletes.length));
      const gone = await page.evaluate(() => {
        const menu = document.querySelector('#message-menu');
        const list = document.querySelector('#messages');
        return {
          hidden: menu ? menu.hidden : null,
          actions: menu ? menu.querySelectorAll('[data-message-menu-action]').length : 0,
          row: !!document.querySelector('#messages .msg[data-id="601"]'),
          // The list has to be consistent afterwards: the other messages are
          // still drawn, in order, and no stale expanded state is left behind on
          // a trigger that no longer owns a menu.
          others: Array.from(list.querySelectorAll('.msg')).map((el) => el.dataset.id).join(','),
          staleExpanded: list.querySelectorAll('[aria-expanded="true"]').length,
        };
      });
      // Named for what it actually covers: the delete action closes the menu it
      // was used from, which it does on main too. It does NOT exercise the
      // message-vanishing path - with the observer's close disabled this stays
      // green - so the case above, driven by the stream, is the one that covers
      // a message going away underneath an open menu.
      check('the delete action closes the menu it was used from',
        gone.hidden === true && gone.actions === 0, JSON.stringify(gone));
      // 601 goes with this action and 603 went with the stream case above, so
      // the list is down to the message neither of them touched.
      check('the deleted message is gone and the list stays consistent',
        gone.row === false && gone.others === '602' && gone.staleExpanded === 0, JSON.stringify(gone));
    }

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await page.close();
  }

  await browser.close();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  // Exit explicitly: an open event-stream connection can otherwise keep the
  // process alive after the browser is gone, and a harness that prints a green
  // report and then hangs is a red harness under run-all.sh's 180s bound.
  process.exit(failed.length ? 1 : 0);
})();
