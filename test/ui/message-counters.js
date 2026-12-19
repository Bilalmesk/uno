// A channel post shows the view counter and the number of comments Telegram
// reported for it, compacted the way Telegram Desktop does (1.2K). A post
// without a counter shows none instead of a zero, a supergroup is stored as the
// channel kind but is not a broadcast channel and shows neither, and a live
// view update repaints only the counter without replacing the bubble. An edit
// that arrives without counters keeps the ones already known.
//
//   node test/ui/message-counters.js
//
// Self-contained like forwarded.js: it serves web/static itself.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const basePeer = (key, kind, id, title, extra = {}) => ({ key, kind, id, access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, ...extra });

const CHANNEL = basePeer('channel:77', 'channel', 77, 'Oujda News');
const SUPERGROUP = basePeer('channel:78', 'channel', 78, 'Oujda Group', { group: true });
const USER = basePeer('user:1', 'user', 1, 'Karim El Yaagoubi', { username: 'karim', status: 'online', status_at: NOW });

const message = (peer_key, id, text, extra = {}) => ({
  peer_key, msg_id: id, sender_key: peer_key, ts: NOW - 500 + id, text,
  media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  ...extra,
});

// 901: both counters, compacted. 902: views only. 903: neither. 904: millions.
// 905: singular. 906: a photo post (its time sits on the picture).
const getChannel = () => [
  message('channel:77', 901, 'The port reopens on Monday.', { views: 1200, replies: 7 }),
  message('channel:77', 902, 'Traffic is back to normal.', { views: 999 }),
  message('channel:77', 903, 'No counter reported yet.'),
  message('channel:77', 904, 'A million reads.', { views: 1200000, replies: 1500 }),
  message('channel:77', 905, 'One of each.', { views: 1, replies: 1 }),
  message('channel:77', 906, '', { media_kind: 'photo', media_json: '{"w":320,"h":200}', views: 2400 }),
];
let channelMsgs = getChannel();
const superMsgs = [message('channel:78', 910, 'A group message.', { views: 500, replies: 3 })];
const userMsgs = [message('user:1', 920, 'A private message.', { views: 300, replies: 5 })];

const PEERS = { 'channel:77': CHANNEL, 'channel:78': SUPERGROUP, 'user:1': USER };
const DIALOGS = [
  { peer: CHANNEL, dialog: { peer_key: 'channel:77', pinned: false, unread: 0, top_message: 906, read_outbox: 906, read_inbox: 906, folder: 0, order_ts: NOW }, last: channelMsgs[5] },
  { peer: SUPERGROUP, dialog: { peer_key: 'channel:78', pinned: false, unread: 0, top_message: 910, read_outbox: 910, read_inbox: 910, folder: 0, order_ts: NOW - 10 }, last: superMsgs[0] },
  { peer: USER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 920, read_outbox: 920, read_inbox: 920, folder: 0, order_ts: NOW - 20 }, last: userMsgs[0] },
];

function serve() {
  const streams = [];
  const json = (res, obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
      self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const peer = url.searchParams.get('peer');
      const messages = peer === 'channel:78' ? superMsgs : peer === 'user:1' ? userMsgs : channelMsgs;
      const peers = peer === 'channel:78' ? { 'channel:78': SUPERGROUP } : peer === 'user:1' ? { 'user:1': USER } : { 'channel:77': CHANNEL };
      return json(res, { messages, peers, read_outbox: 999999, read_inbox: 999999 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar' || p === '/api/media-b64') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    // Live updates, shaped exactly like the core's hub events.
    if (p === '/test/views') {
      const id = Number(url.searchParams.get('id'));
      const views = Number(url.searchParams.get('views'));
      const payload = { peer_key: 'channel:77', msg_id: id, views };
      streams.forEach((s) => s.write(`event: message_views\ndata: ${JSON.stringify(payload)}\n\n`));
      return json(res, { pushed: streams.length });
    }
    if (p === '/test/edit-without-counters') {
      const id = Number(url.searchParams.get('id'));
      const edited = { ...channelMsgs.find((m) => m.msg_id === id), text: 'Edited post, no counters in this copy', edit_ts: NOW + 5 };
      delete edited.views; delete edited.replies;
      channelMsgs = channelMsgs.map((m) => (m.msg_id === id ? edited : m));
      streams.forEach((s) => s.write(`event: message\ndata: ${JSON.stringify({ peer_key: 'channel:77', message: edited, edited: true })}\n\n`));
      return json(res, { pushed: streams.length });
    }
    if (p === '/test/views-other-chat') {
      const payload = { peer_key: 'channel:78', msg_id: 910, views: 999 };
      streams.forEach((s) => s.write(`event: message_views\ndata: ${JSON.stringify(payload)}\n\n`));
      return json(res, { pushed: streams.length });
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
  server.on('close', () => streams.forEach((s) => s.end()));
  return server;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 } });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`${base}/#peer=channel:77`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg[data-id="901"]');
    await sleep(700);

    const read = (id) => page.evaluate((wanted) => {
      const row = document.querySelector(`#messages .msg[data-id="${wanted}"]`);
      if (!row) return { missing: true };
      const meta = row.querySelector('.meta');
      const views = row.querySelector('.meta .msg-views');
      const comments = row.querySelector('.meta .msg-comments');
      const body = row.querySelector('.body');
      return {
        meta: meta ? meta.textContent.trim() : '',
        views: views ? views.textContent.trim() : null,
        comments: comments ? comments.textContent.trim() : null,
        bodyText: body ? body.textContent.trim() : '',
        dir: views ? getComputedStyle(views).direction : null,
        metaCount: row.querySelectorAll('.meta').length,
      };
    }, id);

    const r901 = await read(901);
    check('a post with both counters shows compacted views and comments beside the time',
      r901.views === '1.2K views' && r901.comments === '7 comments' && /\d{1,2}:\d{2}/.test(r901.meta),
      JSON.stringify(r901));
    check('the counters sit inside the timestamp line, not in the post body',
      r901.metaCount === 1 && r901.bodyText === 'The port reopens on Monday.' && !/views|comments/.test(r901.bodyText),
      JSON.stringify(r901));

    const r902 = await read(902);
    check('a post with views only shows no comment count and no zero',
      r902.views === '999 views' && r902.comments === null && !/\b0\b/.test(r902.meta), JSON.stringify(r902));

    const r903 = await read(903);
    check('a post with no reported counter draws no counter at all',
      r903.views === null && r903.comments === null && r903.metaCount === 1, JSON.stringify(r903));

    const r904 = await read(904);
    check('a million views and 1.5K comments compact the same way',
      r904.views === '1.2M views' && r904.comments === '1.5K comments', JSON.stringify(r904));

    const r905 = await read(905);
    check('one view and one comment use the singular labels',
      r905.views === '1 view' && r905.comments === '1 comment', JSON.stringify(r905));

    const r906 = await read(906);
    check('a photo post keeps its counter on the overlaid time',
      r906.views === '2.4K views' && r906.metaCount === 1, JSON.stringify(r906));

    // Live view update: the counter moves in place and the bubble is the same node.
    const before = await page.evaluate(() => {
      window.__row901 = document.querySelector('#messages .msg[data-id="901"]');
      window.__meta901 = window.__row901.querySelector('.meta');
      return true;
    });
    await page.evaluate(async () => { await fetch('/test/views?id=901&views=1500'); });
    await sleep(500);
    const live = await read(901);
    const identity = await page.evaluate(() => {
      const row = document.querySelector('#messages .msg[data-id="901"]');
      return { sameRow: row === window.__row901, sameMeta: row?.querySelector('.meta') === window.__meta901 };
    });
    check('a live view update repaints only the counter, not the bubble',
      live.views === '1.5K views' && live.comments === '7 comments' && live.bodyText === 'The port reopens on Monday.' &&
      identity.sameRow && identity.sameMeta, `${JSON.stringify(live)} ${JSON.stringify(identity)}`);

    // Stale lower count and another chat: neither moves this row.
    await page.evaluate(async () => { await fetch('/test/views?id=901&views=1400'); await fetch('/test/views-other-chat'); });
    await sleep(500);
    const stale = await read(901);
    check('a lower or other-chat view update never moves the counter backwards',
      stale.views === '1.5K views' && stale.comments === '7 comments', JSON.stringify(stale));

    // An edit that arrives without counters keeps the known ones.
    await page.evaluate(async () => { await fetch('/test/edit-without-counters?id=901'); });
    await sleep(600);
    const edited = await read(901);
    check('an edit without counters keeps the views and comments already known',
      edited.views === '1.5K views' && edited.comments === '7 comments' &&
      edited.bodyText === 'Edited post, no counters in this copy', JSON.stringify(edited));

    // Arabic: labels are translated and the numbers stay left to right.
    const arabic = await page.evaluate(() => {
      LANG = 'ar';
      applyLocale();
      renderMessages();
      const row = document.querySelector('#messages .msg[data-id="901"]');
      const views = row?.querySelector('.meta .msg-views');
      const comments = row?.querySelector('.meta .msg-comments');
      const out = {
        dir: document.documentElement.dir,
        views: views ? views.textContent.trim() : null,
        comments: comments ? comments.textContent.trim() : null,
        viewsDir: views ? getComputedStyle(views).direction : null,
      };
      LANG = 'en'; applyLocale(); renderMessages();
      return out;
    });
    check('the counters are translated in Arabic and keep Latin digits',
      arabic.dir === 'rtl' && arabic.views === '1.5K مشاهدة' && arabic.comments === '7 تعليق' && arabic.viewsDir === 'ltr',
      JSON.stringify(arabic));

    // A supergroup (channel kind with group=true) and a private chat show none.
    // The open chat is switched through the app's own navigation; changing only
    // the URL hash does not reopen a chat in a running document.
    await page.evaluate(() => openPeer('channel:78'));
    await page.waitForSelector('#messages .msg[data-id="910"]');
    await sleep(400);
    const group = await read(910);
    check('a supergroup message shows no view or comment counter',
      group.views === null && group.comments === null && group.metaCount === 1, JSON.stringify(group));

    await page.evaluate(() => openPeer('user:1'));
    await page.waitForSelector('#messages .msg[data-id="920"]');
    await sleep(400);
    const direct = await read(920);
    check('a private chat message shows no view or comment counter',
      direct.views === null && direct.comments === null && direct.metaCount === 1, JSON.stringify(direct));

    check('no page errors', errors.length === 0, JSON.stringify(errors));
  } catch (err) {
    check('the run reached its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    server.close();
  }
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
