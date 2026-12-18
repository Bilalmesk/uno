// A row whose last message is a call, and whose chat is holding an unsent
// draft, used to look exactly the same with and without the draft: previewOf
// returned the call sentence before it built the draft marker, so only the CSS
// colour changed. The marker now says the composer holds something unsent, on
// every preview, and the call sentence is still not doubled by a speaker name.
//
// This harness checks that in English and in Arabic, then that clearing the
// draft takes the marker away, and that the marker comes back after typing
// stops, so the typing label and the draft marker do not fight over the row.
//
//   node test/ui/call-draft-preview.js
//
// Self-contained: it serves web/static itself and pushes real SSE typing
// frames, so the paths exercised are the ones the app uses.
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
  peer('chat:3', 'Build crew', 'chat'),
  peer('user:5', 'Youssef Bouziani', 'user'),
];

// The call payload is the shape the core sends and call-details.js already
// pins: a service message with a direction, a reason and a duration.
const call = (peerKey, id, extra = {}) => ({
  peer_key: peerKey, msg_id: id, sender_key: extra.sender_key || peerKey, ts: NOW - 600 + id,
  text: '', media_kind: 'service',
  media_json: JSON.stringify({ kind: 'service', name: 'callended', call_direction: 'in', call_reason: 'ended', duration: 75 }),
  entities: '', out: Boolean(extra.out), reply_to: 0, edit_ts: 0, reactions: '',
});

const LAST = {
  'user:1': {
    peer_key: 'user:1', msg_id: 901, sender_key: 'user:1', ts: NOW - 599, text: 'plain incoming text',
    media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  // The group's last message is a call from someone else, which is the shape
  // where a speaker prefix could double the sentence.
  'chat:3': call('chat:3', 903, { sender_key: 'user:5' }),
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
        self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      const senders = { 'user:5': PEERS[2] };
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
    const open = async (lang) => {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
      await page.evaluateOnNewDocument((language) => {
        if (language) localStorage.setItem('uno-lang', language);
      }, lang || null);
      await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForSelector('#chatlist .row[data-peer="chat:3"]', { timeout: 8000 });
      await sleep(500);
      return { page, errors };
    };
    const writeDraft = async (page, text) => {
      await page.click('#chatlist .row[data-peer="chat:3"]');
      await page.waitForFunction(() => !document.querySelector('#chat-pane').hidden, { timeout: 6000 });
      await page.type('#composer', text);
      await sleep(700); // the draft save is debounced
      await page.click('#chatlist .row[data-peer="user:1"]');
      await sleep(500);
    };

    // English.
    const en = await open(null);
    const quietEn = await rowPreview(en.page, 'chat:3');
    check('a call is named in the row without a draft',
      !!quietEn && /call/i.test(quietEn), quietEn);
    await writeDraft(en.page, 'half-written note');
    const draftedEn = await rowPreview(en.page, 'chat:3');
    check('an unsent draft on a call row is marked as a draft',
      !!draftedEn && draftedEn.startsWith('Draft: Not sent · '), draftedEn);
    check('the draft row still names the call exactly as the quiet row did',
      !!draftedEn && draftedEn.slice('Draft: Not sent · '.length) === quietEn, `${quietEn} -> ${draftedEn}`);
    check('the call row does not name the speaker twice',
      !!draftedEn && !draftedEn.includes('Youssef'), draftedEn);

    // Clearing the draft takes the marker away and leaves the call.
    await en.page.click('#chatlist .row[data-peer="chat:3"]');
    await sleep(400);
    await en.page.evaluate(() => { const box = document.querySelector('#composer'); box.value = ''; box.dispatchEvent(new Event('input')); });
    await sleep(700);
    await en.page.click('#chatlist .row[data-peer="user:1"]');
    await sleep(500);
    const clearedEn = await rowPreview(en.page, 'chat:3');
    check('clearing the draft returns the row to the bare call',
      clearedEn === quietEn, `${quietEn} -> ${clearedEn}`);

    // Typing takes the row, and the marker comes back when typing stops.
    await writeDraft(en.page, 'half-written note');
    await push({ peer_key: 'chat:3', user_key: 'user:5', action: 'typing' });
    await sleep(400);
    const typingEn = await rowPreview(en.page, 'chat:3');
    check('typing outranks the draft marker while someone is typing',
      typingEn === 'typing…', typingEn);
    await push({ peer_key: 'chat:3', user_key: 'user:5', action: 'cancel' });
    await sleep(400);
    const afterEn = await rowPreview(en.page, 'chat:3');
    check('the draft marker comes back once typing stops',
      afterEn === draftedEn, `${typingEn} -> ${afterEn}`);
    check('no page errors, English', en.errors.length === 0, en.errors.join(' | '));
    await en.page.close();

    // Arabic.
    const ar = await open('ar');
    // The English pass left a draft in the same profile, so the Arabic quiet
    // row has to be read with the composer actually empty.
    await ar.page.click('#chatlist .row[data-peer="chat:3"]');
    await sleep(400);
    await ar.page.evaluate(() => { const box = document.querySelector('#composer'); box.value = ''; box.dispatchEvent(new Event('input')); });
    await sleep(700);
    await ar.page.click('#chatlist .row[data-peer="user:1"]');
    await sleep(500);
    const quietAr = await rowPreview(ar.page, 'chat:3');
    check('the Arabic row shows the bare call once the draft is gone',
      !!quietAr && !quietAr.startsWith('مسودة'), quietAr);
    await writeDraft(ar.page, 'نص نصف مكتوب');
    const draftedAr = await rowPreview(ar.page, 'chat:3');
    check('the Arabic row marks an unsent draft on a call',
      !!draftedAr && draftedAr.startsWith('مسودة: لم تُرسل · '), draftedAr);
    check('the Arabic draft row still names the call exactly as the quiet row did',
      !!draftedAr && draftedAr.slice('مسودة: لم تُرسل · '.length) === quietAr, `${quietAr} -> ${draftedAr}`);
    check('the Arabic call row does not name the speaker twice',
      !!draftedAr && !draftedAr.includes('يوسف') && !draftedAr.includes('Youssef'), draftedAr);
    check('no page errors, Arabic', ar.errors.length === 0, ar.errors.join(' | '));
    await ar.page.close();
  } finally {
    await browser.close();
    app.server.close();
  }
  const failed = results.filter((r) => !r.ok);
  results.forEach((r) => console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`));
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
