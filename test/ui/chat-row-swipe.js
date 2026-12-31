// A chat row answers a finger the way a phone does: drag it left and it slides,
// and letting go past the limit archives the chat. A short drag snaps back, a
// vertical drag is the list scrolling, and a mouse never starts one - a mouse
// drag is a selection, and the row's own button and menu already cover archive.
//
//   node test/ui/chat-row-swipe.js
//
// Self-contained like chat-hover-preview.js: it serves web/static itself, so no
// Python stub and no fixed port. The archive action is recorded by this server
// so the assertion is about what the app asked the core to do, not about a row
// disappearing because the fixture forgot it.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title, kind, extra = {}) => ({
  key, kind, id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW, ...extra,
});

const PEERS = [
  peer('user:1', 'Karim El Yaagoubi', 'user'),
  peer('user:2', 'Hamza Amrani', 'user'),
  peer('user:3', 'Hicham Bennani', 'user'),
  // Enough chats that the list really scrolls: a two-row list cannot tell a
  // vertical drag from a horizontal one, because there is nowhere to scroll.
  ...Array.from({ length: 24 }, (_, i) => peer(`user:${100 + i}`, `Filler chat ${String(i + 1).padStart(2, '0')}`, 'user')),
];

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
  const actions = [];
  const archived = new Set();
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
    if (p === '/api/dialogs') {
      // The list the core would report: a chat that was archived is not in it.
      return json(res, { dialogs: DIALOGS.filter((d) => !archived.has(d.peer.key)) });
    }
    if (p === '/api/dialog/action' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        actions.push({ peer: body.peer, action: body.action });
        if (body.action === 'archive') archived.add(body.peer);
        if (body.action === 'unarchive') archived.delete(body.peer);
        const entry = DIALOGS.find(d => d.peer.key === body.peer)?.dialog;
        if (entry && ['mute', 'unmute'].includes(body.action)) entry.mute_until = body.action === 'mute' ? 2147483647 : 0;
        if (entry && ['mark_read', 'mark_unread'].includes(body.action)) entry.unread_mark = body.action === 'mark_unread';
        if (entry && ['pin', 'unpin'].includes(body.action)) entry.pinned = body.action === 'pin';
        json(res, { ok: true });
      });
      return;
    }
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
  return { server, actions };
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

    const drag = (key, dx, dy, pointerType, endEvent = 'pointerup') => page.evaluate((k, x, y, type, endEvent) => {
      const row = document.querySelector(`#chatlist .row[data-peer="${k}"]`);
      const box = row.getBoundingClientRect();
      const startX = box.left + box.width / 2;
      const startY = box.top + box.height / 2;
      const fire = (name, cx, cy) => row.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerType: type, button: 0, buttons: 1,
        clientX: cx, clientY: cy, pointerId: 7, isPrimary: true,
      }));
      fire('pointerdown', startX, startY);
      fire('pointermove', startX + x / 2, startY + y / 2);
      const mid = row.style.transform;
      fire('pointermove', startX + x, startY + y);
      fire(endEvent, startX + x, startY + y);
      return { mid, end: row.style.transform, swiping: row.classList.contains('swiping') };
    }, key, dx, dy, pointerType, endEvent);

    const rowPeers = () => page.evaluate(() => Array.from(document.querySelectorAll('#chatlist .row[data-peer]')).map((r) => r.dataset.peer));

    // A short drag snaps back and asks for nothing.
    const short = await drag('user:2', -30, 0, 'touch');
    await sleep(250);
    check('a short drag slides the row and then lets it go',
      short.mid !== '' && short.end === '' && (await rowPeers()).includes('user:2'), JSON.stringify(short));
    check('a short drag archives nothing', app.actions.length === 0, JSON.stringify(app.actions));

    // A vertical drag is the list scrolling.
    const vertical = await drag('user:2', -20, -70, 'touch');
    await sleep(250);
    check('a vertical drag does not move the row',
      vertical.mid === '' && (await rowPeers()).includes('user:2'), JSON.stringify(vertical));

    // A mouse never starts one.
    const mouse = await drag('user:2', -140, 0, 'mouse');
    await sleep(250);
    check('a mouse drag does not swipe or archive',
      mouse.mid === '' && app.actions.length === 0 && (await rowPeers()).includes('user:2'), JSON.stringify({ mouse, actions: app.actions }));

    // A long drag archives the chat, through the same action the button uses.
    const long = await drag('user:2', -140, 0, 'touch');
    await sleep(500);
    check('a long drag asks the core to archive that chat',
      app.actions.length === 1 && app.actions[0].peer === 'user:2' && app.actions[0].action === 'archive',
      JSON.stringify(app.actions));
    check('the archived chat leaves the list', !(await rowPeers()).includes('user:2'), JSON.stringify(await rowPeers()));
    check('the row does not stay dragged', long.end === '', JSON.stringify(long));

    // A second contact cannot take over a gesture, and cannot archive a row the
    // first one never touched. Pointer 1 drags row A partway; pointer 2 lands on
    // row B, drags it past the limit and lifts. Only the first gesture may end,
    // and it ended short, so nothing is archived.
    const beforeSecond = app.actions.length;
    const secondContact = await page.evaluate(() => {
      // Two rows that are certainly still listed: user:2 was archived earlier
      // in this run by the synthetic long drag.
      const rowA = document.querySelector('#chatlist .row[data-peer="user:1"]');
      const rowB = document.querySelector('#chatlist .row[data-peer="user:100"]');
      const at = (row) => {
        const b = row.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      };
      const fire = (row, name, cx, cy, id) => row.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerType: 'touch', button: 0, buttons: 1,
        clientX: cx, clientY: cy, pointerId: id, isPrimary: id === 1,
      }));
      const a = at(rowA);
      const b = at(rowB);
      fire(rowA, 'pointerdown', a.x, a.y, 1);
      fire(rowA, 'pointermove', a.x - 50, a.y, 1);
      const aMid = rowA.style.transform;
      // Second finger, different row, past the limit.
      fire(rowB, 'pointerdown', b.x, b.y, 2);
      fire(rowB, 'pointermove', b.x - 160, b.y, 2);
      const bMid = rowB.style.transform;
      fire(rowB, 'pointerup', b.x - 160, b.y, 2);
      const afterBUp = rowB.style.transform;
      fire(rowA, 'pointerup', a.x - 50, a.y, 1);
      return { aMid, bMid, afterBUp, aEnd: rowA.style.transform };
    });
    await sleep(400);
    check('a second contact cannot move another row',
      secondContact.aMid !== '' && secondContact.bMid === '' && secondContact.afterBUp === '',
      JSON.stringify(secondContact));
    check('and the second contact archives nothing',
      app.actions.length === beforeSecond, JSON.stringify(app.actions.slice(beforeSecond)));

    // A gesture that started on one account must not land on another.
    const beforeSwitch = app.actions.length;
    const switched = await page.evaluate(() => {
      const row = document.querySelector('#chatlist .row[data-peer="user:1"]');
      const box = row.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const fire = (name, cx) => row.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerType: 'touch', button: 0, buttons: 1,
        clientX: cx, clientY: y, pointerId: 11, isPrimary: true,
      }));
      fire('pointerdown', x);
      fire('pointermove', x - 60);
      fire('pointermove', x - 140);
      // The account changes between the drag starting and the finger lifting.
      accountView.snapshot = { scope: 'different fixture account' };
      fire('pointerup', x - 140);
      return row.style.transform;
    });
    await sleep(400);
    check('a swipe that crosses an account switch archives nothing',
      app.actions.length === beforeSwitch, JSON.stringify({ actions: app.actions.length, transform: switched }));
    await page.evaluate(() => { accountView.snapshot = null; });

    // Everything above dispatches PointerEvents straight at a row, which never
    // runs the browser's own gesture arbitration - the part that decides on a
    // device whether a horizontal drag belongs to the page or the scroller. This
    // block drives Chrome's real touch pipeline instead.
    const client = await page.createCDPSession();
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer]');
    await sleep(600);

    const rowBox = (key) => page.evaluate((k) => {
      const row = document.querySelector(`#chatlist .row[data-peer="${k}"]`);
      if (!row) return null;
      const b = row.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, touchAction: getComputedStyle(row).touchAction };
    }, key);

    const touchDrag = async (from, dx, dy, steps = 8) => {
      const point = (x, y) => [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }];
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from.x, from.y) });
      for (let i = 1; i <= steps; i += 1) {
        await client.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: point(from.x + (dx * i) / steps, from.y + (dy * i) / steps),
        });
        await sleep(16);
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(400);
    };

    const start = await rowBox('user:3');
    check('the row tells the browser a horizontal drag belongs to the page',
      start && start.touchAction === 'pan-y', JSON.stringify(start && start.touchAction));

    // A real touch drag up scrolls the list and archives nothing.
    await page.evaluate(() => { document.querySelector('#chatlist').scrollTop = 0; });
    const beforeVertical = app.actions.length;
    const scroller = await rowBox('user:1');
    await touchDrag(scroller, 0, -240);
    const scrolled = await page.evaluate(() => Math.round(document.querySelector('#chatlist').scrollTop));
    check('a real touch drag up scrolls the list and archives nothing',
      app.actions.length === beforeVertical && scrolled > 0, JSON.stringify({ actions: app.actions.length, scrolled }));

    // A real tap still opens the chat.
    const tapAt = await rowBox('user:1');
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tapAt.x, y: tapAt.y, id: 2, force: 1 }] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(500);
    const opened = await page.evaluate(() => state.active);
    check('a real tap opens the chat it lands on', opened === 'user:1', JSON.stringify(opened));

    // A real touch drag left archives that chat, and nothing else.
    const beforeHorizontal = app.actions.length;
    // Back to the top: the vertical drag above left the list scrolled, and a row
    // above the fold cannot be swiped.
    await page.evaluate(() => { document.querySelector('#chatlist').scrollTop = 0; });
    await sleep(200);
    const swipeFrom = await rowBox('user:3');
    await touchDrag(swipeFrom, -160, 0);
    const added = app.actions.slice(beforeHorizontal);
    check('a real touch drag archives that chat',
      added.length === 1 && added[0].peer === 'user:3' && added[0].action === 'archive',
      JSON.stringify(added));
    check('and the chat leaves the list', !(await rowPeers()).includes('user:3'), JSON.stringify(await rowPeers()));

    const beforeCancel = app.actions.length;
    const canceled = await drag('user:1', -150, 0, 'touch', 'pointercancel');
    await sleep(250);
    check('a full-distance canceled swipe resets the row without archiving',
      canceled.mid !== '' && canceled.end === '' && !canceled.swiping &&
      app.actions.length === beforeCancel, JSON.stringify({ canceled, actions: app.actions.slice(beforeCancel) }));

    const beforeSync = app.actions.length;
    const synced = await page.evaluate(() => {
      const key = savedMessagesKey();
      const list = document.querySelector('#chatlist');
      const row = [...list.querySelectorAll('.row[data-peer]')].find((el) => el.dataset.peer === key);
      if (!row || row.querySelector('[data-row-archive]')) return false;
      const box = row.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const fire = (target, type, clientX) => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 17, button: 0,
        clientX, clientY: y, isPrimary: true,
      }));
      fire(row, 'pointerdown', x);
      fire(row, 'pointermove', x - 150);
      const original = virtualSavedMessagesRow();
      if (!original) return false;
      state.dialogs.push({
        peer: original.peer, dialog: { ...original.dialog, peer_key: key }, last: null,
      });
      renderDialogs();
      const live = [...list.querySelectorAll('.row[data-peer]')].find((el) => el.dataset.peer === key);
      // Deliver the release to the list after replacement of the original node.
      const archiveArrived = !!live?.querySelector('[data-row-archive]');
      fire(list, 'pointerup', x - 150);
      return archiveArrived && live !== row;
    });
    await sleep(250);
    check('a swipe begun on the Saved Messages placeholder cannot archive the real dialog',
      synced && app.actions.length === beforeSync, JSON.stringify({ synced, actions: app.actions.slice(beforeSync) }));

    const prefs = async (left, right) => {
      await page.select('#chat-swipe-left', left);
      await page.select('#chat-swipe-right', right);
    };
    const beforePrefs = app.actions.length;
    await prefs('off', 'mute');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:100"]');
    const disabled = await drag('user:100', -125, 0, 'pen');
    check('off survives reload and leaves the row still', !disabled.mid && app.actions.length === beforePrefs, JSON.stringify(disabled));
    for (const [pref, dx, actions] of [
      ['mute', 130, ['mute', 'unmute']],
      ['read', -130, ['mark_unread', 'mark_read']],
      ['pin', 130, ['pin', 'unpin']],
    ]) {
      if (pref !== 'mute') await prefs(dx < 0 ? pref : 'off', dx > 0 ? pref : 'off');
      for (const action of actions) {
        const before = app.actions.length;
        await drag('user:100', dx, 0, 'pen');
        await page.waitForFunction(expected => {
          const chat = state.dialogs.find(d => d.peer.key === 'user:100');
          return chat && !pendingChatMenuActions.size && !chatMenuActions(chat).includes(expected);
        }, {}, action);
        check('swipe requests only ' + action, app.actions.length === before + 1 &&
          app.actions[before].peer === 'user:100' && app.actions[before].action === action, JSON.stringify(app.actions.slice(before)));
      }
    }
    await prefs('delete', 'off');
    const beforeDelete = app.actions.length;
    await drag('user:100', -130, 0, 'touch');
    await page.waitForSelector('#action-confirm[open]');
    await page.click('#action-confirm-cancel');
    check('cancelled deletion sent nothing', app.actions.length === beforeDelete, JSON.stringify(app.actions.slice(beforeDelete)));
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
