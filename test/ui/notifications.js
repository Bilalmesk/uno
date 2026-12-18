// New messages from the chats you are not looking at.
//
// A desktop notification is the shell's job and this repo's shell has no
// notification path at all, so this is the half the interface can own, show and
// actually test: a list of what arrived elsewhere, that respects mute, that stops
// telling you about a chat the moment you open it, and that does not treat an
// edit or a message you sent yourself as news.
//
//   node test/ui/notifications.js
//
// Self-contained, the way contract.js is.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const PEERS = [
  { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW },
  { key: 'user:2', kind: 'user', id: 2, access_hash: 0, title: 'Hamza Amrani', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: '', status_at: 0 },
  // Muted for the next hour.
  { key: 'user:3', kind: 'user', id: 3, access_hash: 0, title: 'Quiet Channel', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: '', status_at: 0 },
];

const dialogs = () => [
  { peer: PEERS[0], dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 900, read_outbox: 900, read_inbox: 900, folder: 0, order_ts: NOW - 10 }, last: msg('user:1', 900, 'the chat you are reading') },
  { peer: PEERS[1], dialog: { peer_key: 'user:2', pinned: false, unread: 1, top_message: 901, read_outbox: 0, read_inbox: 900, folder: 0, order_ts: NOW - 20 }, last: msg('user:2', 901, 'earlier message') },
  { peer: PEERS[2], dialog: { peer_key: 'user:3', pinned: false, unread: 1, top_message: 902, read_outbox: 0, read_inbox: 900, folder: 0, order_ts: NOW - 30, mute_until: NOW + 3600 }, last: msg('user:3', 902, 'a muted chat') },
];

function msg(peerKey, id, text, extra = {}) {
  return {
    peer_key: peerKey, msg_id: id, sender_key: peerKey, ts: NOW + id, text,
    media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
    ...extra,
  };
}

function serve() {
  const streams = [];
  let heldSelect = null;
  const emit = (name, data) => streams.forEach((s) => s.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/auth/logout' && req.method === 'POST') {
      const status = { state: 'need_phone', configured: true, has_api_id: true };
      emit('state', status);
      emit('reset', null);
      return json(res, status);
    }
    // Held until /test/select-release, so a harness can look at the window
    // while an account switch is in flight instead of after it has landed.
    if (p === '/api/accounts/select' && req.method === 'POST') {
      req.on('data', () => {});
      req.on('end', () => { heldSelect = () => json(res, { reload: false }); });
      return;
    }
    if (p === '/test/select-release') {
      const held = heldSelect;
      heldSelect = null;
      if (held) held();
      return json(res, { released: !!held });
    }
    if (p === '/api/dialogs') return json(res, { dialogs: dialogs(), chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const peerKey = url.searchParams.get('peer') || 'user:1';
      const exactAlert = peerKey === 'user:2' && url.searchParams.get('around') === '1640';
      const rows = exactAlert ? [msg(peerKey, 1640, 'The message named in the in-app alert.')]
        : [msg(peerKey, 900, `the last message in ${peerKey}`)];
      return json(res, { messages: rows, peers: {}, read_outbox: 999, read_inbox: 999 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    // Push a live arrival through the same envelope and event name the core uses.
    if (p === '/test/push') {
      const peerKey = url.searchParams.get('peer');
      const id = Number(url.searchParams.get('id') || 1000);
      const edited = url.searchParams.get('edited') === '1';
      const out = url.searchParams.get('out') === '1';
      const message = msg(peerKey, id, `arrived in ${peerKey}`, { out });
      streams.forEach((s) => s.write(`event: message\ndata: ${JSON.stringify({ peer_key: peerKey, message, edited })}\n\n`));
      return json(res, { pushed: streams.length });
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  const push = (params) => ({ peer: params.peer, id: params.id, edited: params.edited ? 1 : 0, out: params.out ? 1 : 0 });
  server.on('close', () => streams.forEach((s) => s.end()));
  return { server, push, emit };
}

const badge = (page) => page.evaluate(() => {
  const el = document.querySelector('#notif-count');
  const btn = document.querySelector('#btn-notifications');
  return { hidden: el?.hidden ?? null, text: el?.textContent?.trim() || null, label: btn?.getAttribute('aria-label') };
});
const pushArrival = (page, app, { peer, id, edited, out }) => page.evaluate(async (qs) => {
  const r = await fetch(`/test/push?${qs}`);
  return (await r.json()).pushed;
}, `peer=${encodeURIComponent(peer)}&id=${id}${edited ? '&edited=1' : ''}${out ? '&out=1' : ''}`);

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#chatlist .row[data-peer="user:2"]', { timeout: 8000 });
  await sleep(500);
  return { page, errors };
}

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
  try {
    const { page, errors } = await open(browser, port);

    // 1. Nothing new yet: no badge, plain accessible name.
    const before = await badge(page);
    check('no badge before anything arrives', before.hidden === true, JSON.stringify(before));
    check('the control is named before there is a count', before.label === 'Notifications', before.label);

    // 2. A message in another chat is news.
    const pushed = await pushArrival(page, app, { peer: 'user:2', id: 1101 });
    await sleep(600);
    const one = await badge(page);
    check('a message in another chat is counted', pushed > 0 && one.hidden === false && one.text === '1', JSON.stringify(one));
    check('the accessible name carries the count', one.label === '1 new message' || one.label === '1 new messages', one.label);

    // 3. A muted chat is not news. Mutting a chat is a decision not to be told.
    await pushArrival(page, app, { peer: 'user:3', id: 1102 });
    await sleep(600);
    const afterMuted = await badge(page);
    check('a muted chat does not notify', afterMuted.text === '1', JSON.stringify(afterMuted));

    // 4. The chat you are reading does not notify you about itself, an edit is
    //    not new news, and a message you sent is not news at all.
    await pushArrival(page, app, { peer: 'user:1', id: 1103 });
    await pushArrival(page, app, { peer: 'user:2', id: 1104, edited: true });
    await pushArrival(page, app, { peer: 'user:2', id: 1105, out: true });
    await sleep(600);
    const unchanged = await badge(page);
    check('the open chat, an edit and your own message are not treated as news',
      unchanged.text === '1', JSON.stringify(unchanged));

    // 5. A second chat raises the count and the panel names both.
    await pushArrival(page, app, { peer: 'user:3', id: 1106 });
    await sleep(600);
    // user:3 is muted, so the count must still be 1.
    const stillOne = await badge(page);
    check('a muted chat stays out of the count', stillOne.text === '1', JSON.stringify(stillOne));
    await pushArrival(page, app, { peer: 'user:1', id: 1107 });
    await sleep(400);

    await page.click('#btn-notifications');
    await page.waitForFunction(() => document.querySelector('#notifications')?.open === true, { timeout: 5000 });
    const rows = await page.$$eval('#notifications-list .notification-row', (els) => els.map((el) => ({
      peer: el.dataset.peer,
      title: el.querySelector('.notification-title')?.textContent?.trim(),
      preview: el.querySelector('.notification-preview')?.textContent?.trim(),
      time: el.querySelector('.notification-time')?.textContent?.trim(),
    })));
    check('the panel lists the chat that notified, with a preview and a time',
      rows.length === 1 && rows[0].peer === 'user:2' && /arrived in user:2/.test(rows[0].preview) &&
      rows[0].title === 'Hamza Amrani' && !!rows[0].time, JSON.stringify(rows));

    // 6. Clicking a notification opens that chat and stops telling you about it.
    //    It lands on the message the row names, not just somewhere in the chat,
    //    so the history request carries the message id as `around`.
    await page.evaluate(() => {
      window.__hist = [];
      const real = window.fetch;
      window.fetch = (...args) => {
        const url = String(args[0]);
        if (url.includes('/api/messages')) window.__hist.push(url);
        return real(...args);
      };
    });
    const rowMsgId = await page.$eval('#notifications-list .notification-row[data-peer="user:2"]', (el) => el.dataset.msgId);
    await page.click('#notifications-list .notification-row[data-peer="user:2"]');
    await sleep(700);
    const opened = await page.evaluate(() => ({
      closed: document.querySelector('#notifications')?.open === false,
      chat: document.querySelector('#chat-title')?.textContent?.trim(),
      pane: !document.querySelector('#chat-pane').hidden,
    }));
    const afterOpen = await badge(page);
    check('a notification opens its chat', opened.closed && opened.pane && opened.chat === 'Hamza Amrani', JSON.stringify(opened));
    const hist = await page.evaluate(() => window.__hist || []);
    check('a notification opens the message it names, not just the chat',
      !!rowMsgId && hist.some((url) => url.includes('around=' + rowMsgId)), `${rowMsgId} ${JSON.stringify(hist.slice(0, 3))}`);
    check('opening a chat drops its notifications', afterOpen.hidden === true, JSON.stringify(afterOpen));

    // 7. Opening a chat from the list drops its notifications too. user:1 is not
    //    the open chat at this point, so an arrival there is news.
    await pushArrival(page, app, { peer: 'user:1', id: 1201 });
    await sleep(600);
    const beforeOpen = await badge(page);
    await page.click('#chatlist .row[data-peer="user:1"]');
    await sleep(800);
    const afterListOpen = await badge(page);
    check('the badge tracks a new arrival and clears when you open that chat from the list',
      beforeOpen.text === '1' && afterListOpen.hidden === true, `${beforeOpen.text} → ${afterListOpen.text}`);

    // 8. Clear all empties the panel and the badge.
    await pushArrival(page, app, { peer: 'user:2', id: 1301 });
    await sleep(600);
    await page.click('#btn-notifications');
    await page.waitForFunction(() => document.querySelector('#notifications')?.open === true, { timeout: 5000 });
    await page.click('#notifications-clear');
    await sleep(400);
    const cleared = await page.evaluate(() => ({
      empty: !!document.querySelector('#notifications-list .hit-empty'),
      clearHidden: document.querySelector('#notifications-clear')?.hidden,
      rows: document.querySelectorAll('#notifications-list .notification-row').length,
    }));
    const clearedBadge = await badge(page);
    check('clearing empties the panel and says so', cleared.empty && cleared.rows === 0 && cleared.clearHidden === true, JSON.stringify(cleared));
    check('clearing drops the badge', clearedBadge.hidden === true, JSON.stringify(clearedBadge));
    await page.keyboard.press('Escape');
    await sleep(300);
    const focusBack = await page.evaluate(() => document.activeElement?.id);
    check('Escape returns the keyboard to the notifications control', focusBack === 'btn-notifications', focusBack);

    // 9. With two accounts signed in, the title says which account the message
    //    belongs to, because two chats can share a name.
    await page.evaluate(() => {
      accountView.snapshot = {
        scope: 'a'.repeat(32), active: 'primary',
        profiles: [{ id: 'primary', label: 'Work' }, { id: 'b'.repeat(32), label: 'Personal' }],
      };
    });
    await pushArrival(page, app, { peer: 'user:2', id: 1401 });
    await sleep(600);
    await page.click('#btn-notifications');
    await page.waitForFunction(() => document.querySelector('#notifications')?.open === true, { timeout: 5000 });
    const account = await page.$eval('#notifications-list .notification-row[data-peer="user:2"] .notification-title', (el) => ({
      title: (el.firstChild?.textContent || '').trim(), account: el.querySelector('.notification-account')?.textContent?.trim(),
    }));
    check('with two accounts the notification names the account',
      account.title === 'Hamza Amrani' && !!account.account, JSON.stringify(account));
    await page.evaluate(() => { accountView.snapshot = null; });
    await page.keyboard.press('Escape');
    await sleep(300);
    // With one profile the suffix must not appear at all. The row check above
    // compares the title's own text node, so a stray suffix would not fail it.
    await pushArrival(page, app, { peer: 'user:2', id: 1402 });
    await sleep(600);
    await page.click('#btn-notifications');
    await page.waitForFunction(() => document.querySelector('#notifications')?.open === true, { timeout: 5000 });
    const single = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#notifications-list .notification-row')];
      const fresh = rows.find((r) => r.dataset.msgId === '1402');
      return {
        rows: rows.map((r) => r.dataset.msgId),
        has: !!fresh?.querySelector('.notification-account'),
        title: (fresh?.querySelector('.notification-title')?.firstChild?.textContent || '').trim(),
      };
    });
    check('with one account the notification carries no account suffix',
      single.has === false && single.title.length > 0, JSON.stringify(single));
    await page.keyboard.press('Escape');
    await sleep(300);

    // 10. The panel is capped, so it cannot grow without bound. Push more
    // arrivals than the cap allows and count what survived.
    for (let i = 0; i < 31; i += 1) {
      await pushArrival(page, app, { peer: 'user:2', id: 1500 + i });
    }
    await sleep(900);
    await page.click('#btn-notifications');
    await page.waitForFunction(() => document.querySelector('#notifications')?.open === true, { timeout: 5000 });
    const capped = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#notifications-list .notification-row')];
      return { rows: rows.length, newest: rows[0]?.dataset.msgId, oldest: rows[rows.length - 1]?.dataset.msgId };
    });
    check('the panel keeps the newest thirty and drops the rest',
      capped.rows === 30 && capped.newest === '1530' && capped.oldest === '1501', JSON.stringify(capped));
    await page.keyboard.press('Escape');
    await sleep(300);

    // A new login can reuse the document, including a previously opened list.
    const emptyInbox = () => page.evaluate(() => !document.querySelector('#notifications').open &&
      document.querySelector('#notif-count').hidden &&
      !document.querySelector('#notifications-list').textContent.trim());
    await page.click('#btn-settings');
    await page.click('#settings-tab-account');
    page.once('dialog', dialog => dialog.accept());
    await page.click('#btn-logout');
    await page.waitForSelector('#form-phone', { visible: true });
    check('sign-out scrubs the closed panel and badge', await emptyInbox());
    await pushArrival(page, app, { peer: 'user:2', id: 1600 });
    const ready = id => ({ state: 'ready', configured: true, self: { id, first_name: 'Fixture' } });
    app.emit('state', ready(8));
    await page.waitForSelector('#btn-notifications', { visible: true });
    await page.click('#btn-notifications');
    check('a different login sees no old or signed-out arrivals',
      await page.$eval('#notifications-list', list => !!list.querySelector('.hit-empty')));
    await page.click('#notifications-close');
    await pushArrival(page, app, { peer: 'user:2', id: 1601 });
    await page.waitForFunction(() => state.notifications.some(n => n.msg_id === 1601));
    await page.click('#btn-notifications');
    app.emit('state', { ...ready(8), device_name: 'refreshed' });
    await page.waitForFunction(() => state.status?.device_name === 'refreshed');
    check('same-account refresh keeps a current notification',
      !!await page.$('#notifications[open] [data-msg-id="1601"]'));
    app.emit('state', ready(9));
    await page.waitForFunction(() => state.status?.self?.id === 9);
    check('a direct account change dismisses an open inbox', await emptyInbox());
    await pushArrival(page, app, { peer: 'user:2', id: 1602 });
    await page.waitForFunction(() => state.notifications.some(n => n.msg_id === 1602));
    app.emit('reset', null);
    app.emit('state', { ...ready(9), device_name: 'after reset' });
    await page.waitForFunction(() => state.status?.device_name === 'after reset');
    check('reset retires notification contents', await emptyInbox());

    // A profile switch is not a sign-out: the document survives, so anything
    // the old account left in the bell would be read under the new one. Push a
    // real arrival, leave the panel open across the switch, and let one arrive
    // while the switch is in flight.
    const second = 'a'.repeat(32);
    await page.evaluate((id) => {
      accountView.snapshot = { active: 'primary', scope: 'fixture', profiles: [{ id: 'primary', label: 'First' }, { id, label: 'Second' }] };
    }, second);
    await pushArrival(page, app, { peer: 'user:2', id: 1610 });
    await page.waitForFunction(() => state.notifications.some(n => n.msg_id === 1610));
    await page.click('#btn-notifications');
    await page.waitForFunction(() => document.querySelector('#notifications')?.open === true);
    const switching = page.evaluate((id) => { void chooseAccount(id); }, second);
    await page.waitForFunction(() => accountView.changing === true);
    await pushArrival(page, app, { peer: 'user:2', id: 1611 });
    await sleep(300);
    const inflight = await page.evaluate(() => state.notifications.map(n => n.msg_id));
    check('an arrival during a profile switch is not recorded', !inflight.includes(1611), JSON.stringify(inflight));
    await page.evaluate(() => fetch('/test/select-release'));
    await switching;
    app.emit('state', ready(10));
    await page.waitForFunction(() => state.status?.self?.id === 10);
    const switched = await page.evaluate(() => ({
      open: document.querySelector('#notifications').open,
      ids: state.notifications.map(n => n.msg_id),
      changing: accountView.changing,
    }));
    check('a mid-run profile switch leaves no entry from the old account',
      switched.open === false && switched.changing === false && switched.ids.length === 0 && await emptyInbox(),
      JSON.stringify(switched));

    // An entry belongs to the account that received it. There is no path in the
    // page that changes the session and leaves an entry behind: the status event
    // that carries a new account retires the list. So this row reaches the guard
    // directly, with an entry captured under the old account and the session
    // already moved on, which is the state the guard exists for.
    await pushArrival(page, app, { peer: 'user:2', id: 1620 });
    await page.waitForFunction(() => state.notifications.some(n => n.msg_id === 1620));
    const owned = await page.evaluate(() => JSON.parse(JSON.stringify(state.notifications[0])));
    app.emit('state', ready(11));
    await page.waitForFunction(() => state.status?.self?.id === 11);
    await page.evaluate((entry) => { state.notifications = [entry]; renderNotificationBadge(); openNotifications(); }, owned);
    await page.evaluate(() => {
      window.__hist = [];
      const real = window.fetch;
      window.fetch = (...args) => {
        const url = String(args[0]);
        if (url.includes('/api/messages')) window.__hist.push(url);
        return real(...args);
      };
    });
    const chatBefore = await page.$eval('#chat-title', (el) => el.textContent.trim());
    await page.click('#notifications-list .notification-row[data-peer="user:2"]');
    await sleep(700);
    const foreign = await page.evaluate(() => ({
      hist: window.__hist || [],
      open: document.querySelector('#notifications')?.open,
      chat: document.querySelector('#chat-title')?.textContent?.trim(),
    }));
    check('an entry from another account opens nothing under this one',
      foreign.hist.length === 0 && foreign.open === true && foreign.chat === chatBefore,
      `${JSON.stringify(foreign)} was ${chatBefore}`);
    await page.keyboard.press('Escape');
    await sleep(300);

    // 12. Use the shell bridge so this arrival could publish a native preview.
    //     The bridge records preview requests and forwards API requests normally.
    await page.evaluate(() => {
      window.__toasts = [];
      window.__unnotify = [];
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        if (req.path === '/__shell/notify') { window.__toasts.push(req.body); return; }
        if (req.path === '/__shell/unnotify') {
          window.__unnotify.push(req.body);
          window.__unoReply(req.id, 200, { ok: !window.__unnotifyFails }, '');
          return;
        }
        const init = { method: req.method || 'GET', headers: { 'Content-Type': 'application/json' } };
        if (req.body != null) init.body = JSON.stringify(req.body);
        fetch(req.path, init).then(async (r) => {
          const text = await r.text();
          let parsed = {};
          try { parsed = JSON.parse(text); } catch { parsed = {}; }
          window.__unoReply(req.id, r.status, parsed, req.account_scope || '');
        }).catch(() => window.__unoReply(req.id, 500, {}, req.account_scope || ''));
      } };
    });
    // The reset row above emptied the dialog list, and mute and the chat name
    // both come from it. Load it back through the same bridge the page uses.
    await page.evaluate(async () => { state.dialogs = (await api('/api/dialogs')).dialogs; });
    await pushArrival(page, app, { peer: 'user:2', id: 1640 });
    await page.waitForFunction(() => state.notifications.some(n => n.msg_id === 1640));
    const eligible = await page.evaluate(() => ({
      native: window.__toasts.slice(),
      owner: signedInAccount(),
      entry: state.notifications.find(n => n.msg_id === 1640),
      bridge: useBridge(),
    }));
    check('a normally eligible arrival still enters the in-app bell',
      eligible.bridge && eligible.entry?.peer_key === 'user:2' &&
      eligible.entry.owner === eligible.owner && eligible.entry.title === 'Hamza Amrani' &&
      !eligible.entry.service, JSON.stringify(eligible.entry));
    check('the default sends no native preview IPC for an eligible arrival',
      eligible.native.length === 0, JSON.stringify(eligible.native));
    await pushArrival(page, app, { peer: 'user:3', id: 1641 });
    await pushArrival(page, app, { peer: 'user:2', id: 1642, out: true });
    await sleep(600);
    const quiet = await page.evaluate(() => ({
      nativeCount: window.__toasts.length,
      mutedOrOwn: state.notifications.some(n => n.msg_id === 1641 || n.msg_id === 1642),
    }));
    check('a muted chat and your own message add neither an alert nor a preview',
      quiet.nativeCount === eligible.native.length && !quiet.mutedOrOwn, JSON.stringify(quiet));

    const serviceArrival = await page.evaluate((message) => {
      window.__unoEvent('service_added', { peer_key: message.peer_key, message }, accountView.snapshot?.scope || '');
      return {
        inApp: state.notifications.some(n => n.msg_id === message.msg_id),
        native: window.__toasts.some(n => n.msg_id === message.msg_id),
      };
    }, msg('user:2', 1643, '', {
      media_kind: 'service',
      media_json: '{"kind":"service","name":"callended","call_direction":"in","call_reason":"ended"}',
    }));
    check('a service action with no known timer remains in-app and never reaches the native bridge',
      serviceArrival.inApp && !serviceArrival.native, JSON.stringify(serviceArrival));

    await page.evaluate(() => { window.__hist = []; });
    await page.click('#btn-notifications');
    await page.click('#notifications-list .notification-row[data-msg-id="1640"]');
    await page.waitForSelector('#messages .msg[data-id="1640"].linked', { timeout: 5000 });
    const bell = await page.evaluate(() => ({
      open: document.querySelector('#notifications').open,
      text: document.querySelector('#messages .msg[data-id="1640"]')?.textContent,
      exactHistory: window.__hist.some((href) => {
        const url = new URL(href, location.href);
        return url.searchParams.get('peer') === 'user:2' && url.searchParams.get('around') === '1640';
      }),
    }));
    check('the in-app bell opens and renders the exact message through the shell bridge',
      !bell.open && bell.exactHistory && bell.text?.includes('The message named in the in-app alert.'),
      JSON.stringify(bell));

    // The shell reports an activation back with the three facts it was given,
    // and the page applies the same owning-account rule as the panel.
    await page.evaluate(() => { window.__hist = []; });
    await page.evaluate(() => window.__unoToastActivated(JSON.stringify({ peer: 'user:2', msg_id: 1640, owner: '999999' })));
    await sleep(600);
    const foreignToast = await page.evaluate(() => (window.__hist || []).length);
    check('a toast from another account opens nothing', foreignToast === 0, String(foreignToast));

    // The launch is JSON, so a peer key cannot be split into the wrong fields,
    // and anything that is not a peer key is refused rather than opened. Both
    // cases would be a wrong-chat open under the joined-string form.
    const malformed = await page.evaluate(async () => {
      window.__hist = [];
      window.__unoToastActivated('user:2|1640|' + signedInAccount());
      window.__unoToastActivated(JSON.stringify({ peer: 'user:2|x', msg_id: 1640, owner: signedInAccount() }));
      window.__unoToastActivated(JSON.stringify({ peer: 'user:2', msg_id: 1640 }));
      window.__unoToastActivated('not json');
      await new Promise((resolve) => setTimeout(resolve, 600));
      return (window.__hist || []).length;
    });
    check('a launch that is not a peer key opens nothing', malformed === 0, String(malformed));

    await page.evaluate(() => { window.__hist = []; });
    await page.evaluate(() => window.__unoToastActivated(JSON.stringify({ peer: 'user:2', msg_id: 1640, owner: signedInAccount() })));
    await sleep(800);
    const ownToast = await page.evaluate(() => (window.__hist || []).filter((url) => url.includes('around=1640')).length);
    check('a toast from this account opens the message it names', ownToast > 0, String(ownToast));

    // A toast that arrives while the session is moving must open nothing: the
    // peer belongs to the account on the way out. Same held switch as above.
    await page.evaluate(() => { window.__hist = []; });
    const toastDuringSwitch = page.evaluate((id) => { void chooseAccount(id); }, second);
    await page.waitForFunction(() => accountView.changing === true);
    await page.evaluate(() => window.__unoToastActivated(JSON.stringify({
      peer: 'user:2', msg_id: 1640, owner: signedInAccount(),
    })));
    await sleep(300);
    const midSwitchToast = await page.evaluate(() => (window.__hist || []).length);
    check('a toast activated during a profile switch opens nothing', midSwitchToast === 0, String(midSwitchToast));
    await page.evaluate(() => fetch('/test/select-release'));
    await toastDuringSwitch;

    // Dropping the object is not the same as taking the toast off the screen,
    // and navigation is not the same as reading. Opening a chat changes
    // nothing; the confirmed read cursor is what withdraws the toast, with the
    // account and the message it belongs to.
    await page.evaluate(() => { window.__unnotify = []; });
    await page.evaluate(() => dropNotificationsFor('user:2'));
    await sleep(200);
    const onNavigation = await page.evaluate(() => window.__unnotify.slice());
    check('opening a chat withdraws nothing on its own',
      onNavigation.length === 0, JSON.stringify(onNavigation));

    const readWithdrawal = await page.evaluate(async () => {
      window.__unnotify = [];
      window.__unoEvent('dialog_meta', { peer_key: 'user:2', read_inbox: 901 }, accountView.snapshot?.scope || '');
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { sent: window.__unnotify.slice(), owner: signedInAccount() };
    });
    check('a confirmed read cursor withdraws that chat toast, with its account and message',
      readWithdrawal.sent.length === 1 && readWithdrawal.sent[0].peer === 'user:2' &&
      readWithdrawal.sent[0].owner === readWithdrawal.owner && readWithdrawal.sent[0].msg_id === 901,
      JSON.stringify(readWithdrawal));

    const refused = await page.evaluate(async () => {
      window.__unnotify = [];
      window.__unnotifyFails = true;
      window.__unoEvent('dialog_meta', { peer_key: 'user:1', read_inbox: 950 }, accountView.snapshot?.scope || '');
      await new Promise((resolve) => setTimeout(resolve, 400));
      const shown = [...document.querySelectorAll('.toast, #toast')].map((n) => n.textContent).join(' ');
      window.__unnotifyFails = false;
      return { sent: window.__unnotify.length, shown };
    });
    check('a withdrawal the shell refuses is said, not swallowed',
      refused.sent === 1 && /Could not remove that notification/.test(refused.shown), JSON.stringify(refused));

    // Signing out takes the toasts with it. Kept last on this page because it
    // empties the panel, and the rows above click into it.
    await page.evaluate(() => retireNotifications());
    await sleep(200);
    const withdrewAll = await page.evaluate(() => window.__unnotify.slice());
    check('signing out withdraws every toast, not only the panel rows',
      withdrewAll.some((b) => b && b.all === true), JSON.stringify(withdrewAll));

    // 11. Arabic.
    await page.close();
    const ar = await open(browser, port, 'ar');
    await pushArrival(ar.page, app, { peer: 'user:2', id: 1401 });
    await sleep(600);
    const arLabel = await ar.page.$eval('#btn-notifications', (el) => el.getAttribute('aria-label'));
    await ar.page.click('#btn-notifications');
    await ar.page.waitForFunction(() => document.querySelector('#notifications')?.open === true, { timeout: 5000 });
    const arText = await ar.page.evaluate(() => ({
      title: document.querySelector('#notifications-title').textContent.trim(),
      clear: document.querySelector('#notifications-clear').textContent.trim(),
      close: document.querySelector('#notifications-close').getAttribute('aria-label'),
    }));
    check('the notification count is Arabic', /رسالة جديدة/.test(arLabel), arLabel);
    check('the panel, its clear action and its close control are Arabic',
      arText.title === 'الإشعارات' && arText.clear === 'مسح الكل' && arText.close === 'إغلاق الإشعارات',
      JSON.stringify(arText));
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0, [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();
    // Two rows, because there are two behaviours. A toast can land before the
    // page knows which account is open, which is the stash, and after it, which
    // is the ordinary path. Waiting for the account in both rows would buy
    // determinism by never entering the stash at all.
    const stash = await browser.newPage();
    await stash.setRequestInterception(true);
    let stashState;
    const stashRequested = new Promise(resolve => { stashState = resolve; });
    const stashHistory = [];
    let stashSaw;
    const stashSeen = new Promise(resolve => { stashSaw = resolve; });
    stash.on('request', request => {
      const url = new URL(request.url());
      if (url.searchParams.get('around') === '1640') { stashHistory.push(url); stashSaw(); }
      if (url.pathname === '/api/state') stashState(request);
      else void request.continue();
    });
    await stash.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    const heldStash = await stashRequested;
    // The owner is the account the core is about to report, and the activation
    // lands while /api/state is still held: this is the page that does not know
    // its account yet, so the toast has to be held rather than dropped.
    await stash.evaluate(() => {
      window.__unoToastActivated(JSON.stringify({ peer: 'user:2', msg_id: 1640, owner: '7' }));
    });
    const stashed = await stash.evaluate(() => ({
      pending: toastStartupPending === true,
      held: !!startupToast,
      owner: startupToast ? startupToast.owner : '',
      history: 0,
    }));
    check('a toast that lands before the account is known is held, not dropped',
      stashed.pending && stashed.held && stashed.owner === '7', JSON.stringify(stashed));
    await heldStash.continue();
    const stashOpened = await Promise.race([stashSeen.then(() => true), sleep(5000).then(() => false)]);
    const stashActive = await stash.evaluate(() => state.active);
    const stashCleared = await stash.evaluate(() => ({ pending: toastStartupPending, held: startupToast }));
    check('the held toast is replayed once the account lands, opening the exact chat and message',
      stashOpened && stashHistory.length > 0 && stashActive === 'user:2' && stashCleared.held === null,
      `opened=${stashOpened} history=${stashHistory.length} active=${stashActive} held=${JSON.stringify(stashCleared.held)}`);
    await stash.close();

    const cold = await browser.newPage();
    await cold.setRequestInterception(true);
    let stateRequest;
    const coldHistory = [];
    const requested = new Promise(resolve => { stateRequest = resolve; });
    let sawHistory;
    const historySeen = new Promise(resolve => { sawHistory = resolve; });
    cold.on('request', request => {
      const url = new URL(request.url());
      if (url.searchParams.get('around') === '1640') { coldHistory.push(url); sawHistory(); }
      if (url.pathname === '/api/state') stateRequest(request);
      else void request.continue();
    });
    await cold.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    const heldState = await requested;
    await heldState.continue();
    // The other case: the page already knows its account, so the activation goes
    // straight through the owner guard. The owner is read from the page rather
    // than written as a literal, which is what made this row disagree with the
    // stub's account in the first place.
    await cold.waitForFunction(() => String(signedInAccount()) !== '', { timeout: 5000 });
    const coldOwner = await cold.evaluate(() => String(signedInAccount()));
    await cold.evaluate(owner => {
      window.__unoToastActivated(JSON.stringify({ peer: 'user:2', msg_id: 1640, owner }));
    }, coldOwner);
    const replayed = await Promise.race([historySeen.then(() => true), sleep(5000).then(() => false)]);
    const coldActive = await cold.evaluate(() => state.active);
    check('a toast on a page that already knows its account opens the exact chat and message',
      replayed && coldHistory.length > 0 && coldActive === 'user:2',
      `opened=${replayed} history=${coldHistory.length} active=${coldActive}`);
    await cold.close();

  } catch (err) {
    check('the harness itself completed', false, String(err && err.message || err).slice(0, 300));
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
