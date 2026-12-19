// The chat header answers "who am I talking to, and what are they doing". A
// group that was already typing when you opened it used to keep saying "group"
// in the header until the next typing frame arrived, even though its row in the
// list already said "typing…". The header only consulted live typing for a
// private chat.
//
// The regression covers navigation into a basic group and into a supergroup
// while a frame is already in flight, the final cancel that has to hand the
// subtitle back, typing that starts while the chat is open, and Saved Messages,
// which stays the one chat where nobody else can be typing.
//
//   node test/ui/typing-header.js
//
// Self-contained: it serves web/static itself, and every typing update is a
// real SSE frame, so the event path is exercised rather than an internal call.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);
const SELF = 5012345678;

const peer = (key, title, kind, extra = {}) => ({
  key, kind, id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW, ...extra,
});

const PEERS = [
  peer('user:1', 'Karim El Yaagoubi', 'user'),
  peer('chat:3', 'Build crew', 'chat'),
  peer('channel:14', 'Large team', 'channel', { group: true }),
  peer('user:5', 'Youssef Bouziani', 'user'),
  peer('user:12', 'Photo Chat', 'user'),
  peer('user:' + SELF, 'Bilal Meskine', 'user', { self: true }),
];

const message = (peerKey, id, text, extra = {}) => ({
  peer_key: peerKey, msg_id: id, sender_key: extra.sender_key || peerKey, ts: NOW - 600 + id,
  text, media_kind: '', media_json: '', entities: '', out: Boolean(extra.out),
  reply_to: 0, edit_ts: 0, reactions: '',
});

const LAST = {
  'user:1': message('user:1', 901, 'plain incoming text'),
  'chat:3': message('chat:3', 903, 'the build is green again', { sender_key: 'user:5' }),
  'channel:14': message('channel:14', 914, 'my group post', { out: true }),
  ['user:' + SELF]: message('user:' + SELF, 920, 'note to myself', { out: true }),
};

const DIALOGS = PEERS.filter((p) => LAST[p.key]).map((p) => ({
  peer: p,
  dialog: {
    peer_key: p.key, pinned: false, unread: 0, top_message: LAST[p.key].msg_id,
    read_outbox: LAST[p.key].msg_id, read_inbox: LAST[p.key].msg_id, folder: 0,
    order_ts: LAST[p.key].ts, mute_until: 0,
  },
  last: LAST[p.key],
}));

function serve() {
  const streams = [];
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
        self: { id: SELF, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      const senders = {};
      const byKey = {};
      PEERS.forEach((entry) => { byKey[entry.key] = entry; });
      Object.values(LAST).forEach((m) => {
        if (m.sender_key && m.sender_key !== m.peer_key && byKey[m.sender_key]) senders[m.sender_key] = byKey[m.sender_key];
      });
      return json(res, { dialogs: DIALOGS, chat_folders: { filters: [], mute_default: { group: 0 } }, senders });
    }
    if (p === '/api/messages') {
      const peers = {};
      PEERS.forEach((entry) => { peers[entry.key] = entry; });
      return json(res, { messages: [LAST[url.searchParams.get('peer') || 'user:1']], peers, read_outbox: 999, read_inbox: 999 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    // A typing frame goes through the same SSE name Telegram uses.
    if (p === '/test/push') {
      const name = url.searchParams.get('name') || 'typing';
      const data = JSON.parse(url.searchParams.get('data') || '{}');
      streams.forEach((s) => s.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
      return json(res, { pushed: streams.length });
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  server.on('close', () => streams.forEach((s) => s.end()));
  return { server };
}

const sub = (page) => page.evaluate(() => (document.querySelector('#chat-sub') || {}).textContent || '');
const rowPreview = (page, key) => page.evaluate((k) => {
  const el = document.querySelector(`#chatlist .row[data-peer="${k}"] .row-preview`);
  return el ? el.textContent : null;
}, key);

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
  const push = (payload) => fetch(`http://127.0.0.1:${port}/test/push?name=typing&data=${encodeURIComponent(JSON.stringify(payload))}`).then((r) => r.json());
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('#chatlist .row[data-peer="chat:3"]', { timeout: 8000 });
    await sleep(500);

    const openChat = async (key) => {
      await page.click(`#chatlist .row[data-peer="${key}"]`);
      await page.waitForFunction(() => !document.querySelector('#chat-pane').hidden, { timeout: 6000 });
      await sleep(400);
    };

    // 1. A basic group that is already typing before it is opened.
    await push({ peer_key: 'chat:3', user_key: 'user:5', action: 'typing' });
    await sleep(300);
    check('the row of a typing group says so before the chat is open',
      (await rowPreview(page, 'chat:3')) === 'typing…', await rowPreview(page, 'chat:3'));
    await openChat('chat:3');
    const groupSub = await sub(page);
    check('opening a group that is already typing shows the typing in the header',
      groupSub === 'typing…', groupSub);

    // 2. The final cancel hands the subtitle back.
    await push({ peer_key: 'chat:3', user_key: 'user:5', action: 'cancel' });
    await sleep(300);
    const groupAfter = await sub(page);
    check('a cancel returns the group header to its kind',
      groupAfter === 'group', groupAfter);
    check('the row and the header agree once the typing stops',
      (await rowPreview(page, 'chat:3')) === 'Youssef Bouziani: the build is green again', await rowPreview(page, 'chat:3'));

    // 3. A supergroup opened while a frame is already in flight.
    await push({ peer_key: 'channel:14', user_key: 'user:12', action: 'typing' });
    await sleep(300);
    await openChat('channel:14');
    const superSub = await sub(page);
    check('opening a supergroup that is already typing shows the typing in the header',
      superSub === 'typing…', superSub);

    // 4. Typing that starts while the chat is open, then stops.
    const quiet = await sub(page);
    await push({ peer_key: 'channel:14', user_key: 'user:12', action: 'cancel' });
    await sleep(300);
    const superAfter = await sub(page);
    check('a cancel returns the supergroup header to its kind',
      superAfter !== 'typing…' && superAfter !== quiet, `${quiet} -> ${superAfter}`);
    await push({ peer_key: 'channel:14', user_key: 'user:12', action: 'recording' });
    await sleep(300);
    const recording = await sub(page);
    check('a recording update reaches the header of an open supergroup',
      recording === 'recording a voice message…', recording);
    await push({ peer_key: 'channel:14', user_key: 'user:12', action: 'cancel' });
    await sleep(300);

    // 5. Several speakers in a group.
    await push({ peer_key: 'chat:3', user_key: 'user:5', action: 'typing' });
    await push({ peer_key: 'chat:3', user_key: 'user:12', action: 'typing' });
    await sleep(200);
    await openChat('chat:3');
    const several = await sub(page);
    check('two speakers in a group are described as several, not one',
      several === 'several people are typing…', several);
    await push({ peer_key: 'chat:3', user_key: 'user:5', action: 'cancel' });
    await push({ peer_key: 'chat:3', user_key: 'user:12', action: 'cancel' });
    await sleep(300);

    // 6. Saved Messages keeps its own subtitle; it is the one chat where nobody
    //    else can be typing.
    await push({ peer_key: 'user:' + SELF, user_key: 'user:5', action: 'typing' });
    await sleep(300);
    await openChat('user:' + SELF);
    const saved = await sub(page);
    check('Saved Messages never borrows someone else\'s typing',
      saved === 'Your personal chat', saved);
    // The frame that arrives while Saved Messages is the open chat takes the
    // other path, so it has to be refused where typing state is recorded.
    await push({ peer_key: 'user:' + SELF, user_key: 'user:5', action: 'typing' });
    await sleep(300);
    const savedLive = await sub(page);
    check('a typing frame cannot relabel the open Saved Messages header',
      savedLive === 'Your personal chat', savedLive);
    const savedRow = await rowPreview(page, 'user:' + SELF);
    check('a typing frame cannot relabel the Saved Messages row',
      savedRow === 'You: note to myself', savedRow);
    await push({ peer_key: 'user:' + SELF, user_key: 'user:5', action: 'cancel' });
    await sleep(200);

    // 7. A private chat still shows typing, the behaviour that already worked.
    await push({ peer_key: 'user:1', user_key: 'user:1', action: 'typing' });
    await sleep(200);
    await openChat('user:1');
    const privateSub = await sub(page);
    check('a private chat that is typing still says so in the header',
      privateSub === 'typing…', privateSub);
    await push({ peer_key: 'user:1', user_key: 'user:1', action: 'cancel' });
    await sleep(300);
    check('a private chat falls back to its status, not its kind',
      (await sub(page)) === 'online', await sub(page));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
  }
  const failed = results.filter((r) => !r.ok);
  results.forEach((r) => console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`));
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
