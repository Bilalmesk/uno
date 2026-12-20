// A hover card on a chat row shows what the list already knows: the name, the
// last message, its time, the unread count and the mute state. It must not ask
// the core for anything - a hover that costs a request is worse than no card -
// and it must leave when the pointer does, and stay inside the window.
//
//   node test/ui/chat-hover-preview.js
//
// Self-contained like chat-row-legibility.js: it serves web/static itself, so
// no Python stub and no fixed port. Three rows matter: one ordinary chat, one
// with unread messages, and one that is muted, so the card is held to the exact
// words rather than to the word "unread" appearing somewhere.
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
  peer('user:3', 'Quiet Group', 'chat', { group: true }),
  peer('user:4', 'Busy Chat', 'user'),
];

const message = (peerKey, id, text, extra = {}) => ({
  peer_key: peerKey, msg_id: id, sender_key: extra.sender_key || peerKey, ts: NOW - 600 + id,
  text, media_kind: '', media_json: '', entities: '', out: Boolean(extra.out),
  reply_to: 0, edit_ts: 0, reactions: '',
});

const LAST = {
  'user:1': message('user:1', 901, 'plain incoming text'),
  'user:2': message('user:2', 902, 'plain outgoing text', { out: true }),
  'user:3': message('user:3', 903, 'a muted conversation'),
  'user:4': message('user:4', 904, 'nine things waiting'),
};

const DIALOGS = PEERS.map((p) => ({
  peer: p,
  dialog: {
    peer_key: p.key, pinned: false, unread: p.key === 'user:4' ? 9 : 0,
    top_message: LAST[p.key].msg_id, read_outbox: LAST[p.key].msg_id,
    read_inbox: LAST[p.key].msg_id, folder: 0, order_ts: LAST[p.key].ts,
    ...(p.key === 'user:3' ? { mute_until: NOW + 3600 } : {}),
  },
  last: LAST[p.key],
}));

function serve() {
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
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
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
  return { server };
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

    const card = () => page.evaluate(() => {
      const el = document.querySelector('#chat-hover');
      if (!el || el.hidden) return null;
      return {
        title: el.querySelector('.chat-hover-title')?.textContent?.trim() || '',
        preview: el.querySelector('.chat-hover-preview')?.textContent?.trim() || '',
        time: el.querySelector('.chat-hover-time')?.textContent?.trim() || '',
        unread: el.querySelector('.chat-hover-unread')?.textContent?.trim() || '',
        muted: el.querySelector('.chat-hover-muted')?.textContent?.trim() || '',
        box: el.getBoundingClientRect().toJSON(),
      };
    });
    const rowFacts = (key) => page.evaluate((k) => {
      const el = document.querySelector(`#chatlist .row[data-peer="${k}"]`);
      return el && {
        title: el.querySelector('.row-name')?.textContent?.trim() || '',
        preview: el.querySelector('.row-preview')?.textContent?.trim() || '',
        time: el.querySelector('.row-time')?.textContent?.trim() || '',
      };
    }, key);
    // Hover by coordinates rather than by element: a narrow viewport can put a
    // row under the fold, and ElementHandle.hover throws when it is not
    // clickable, which would report as a crash rather than as a failed row.
    const hover = async (key) => {
      const box = await page.evaluate((k) => {
        const el = document.querySelector(`#chatlist .row[data-peer="${k}"]`);
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const b = el.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }, key);
      if (!box) return;
      await page.mouse.move(box.x, box.y);
      await sleep(400);
    };

    check('no card is drawn before the pointer rests on a row', (await card()) === null);

    const requests = [];
    page.on('request', (req) => requests.push(req.url()));

    // An ordinary chat with nothing unread and no mute.
    const plain = await rowFacts('user:1');
    await hover('user:1');
    const shown = await card();
    check('resting on a row draws the card', !!shown, JSON.stringify(shown));
    check('the card names the chat, by value', shown && shown.title === plain.title, JSON.stringify(shown && shown.title));
    check('the card says when the last message arrived, by value',
      shown && shown.time === plain.time && shown.time.length > 0, JSON.stringify(shown && shown.time));
    check('a chat with nothing unread says exactly "No unread"', shown && shown.unread === 'No unread', JSON.stringify(shown && shown.unread));
    check('an unmuted chat says exactly "Not muted"', shown && shown.muted === 'Not muted', JSON.stringify(shown && shown.muted));

    // Crossing the same row's children must not rebuild or dismiss its card.
    const title = await page.$('#chat-hover .chat-hover-title');
    const row = '#chatlist .row[data-peer="user:1"]';
    await page.hover(row + ' .avatar');
    await page.hover(row + ' .row-preview');
    check('moving inside one chat keeps the same visible card', title && await title.evaluate(el =>
      el.isConnected && !el.parentElement.hidden && !!document.querySelector('#chatlist .row-preview:hover')));
    await title?.dispose();

    const draft = await page.evaluate(() => {
      const key = profileKey('uno-draft:user:1');
      localStorage.setItem(key, 'private text');
      const original = Storage.prototype.key;
      let enumerated = 0;
      Storage.prototype.key = function (index) { enumerated++; return original.call(this, index); };
      try {
        const html = chatHoverHTML(state.dialogs.find(d => d.peer.key === 'user:1'));
        return { enumerated, marked: html.includes(t('Draft')), leaked: html.includes('private text') };
      } finally {
        Storage.prototype.key = original;
        localStorage.removeItem(key);
      }
    });
    check('the card checks just its own draft and keeps its text private',
      draft.marked && !draft.leaked && draft.enumerated === 0, JSON.stringify(draft));

    // A chat with nine unread: the count has to be the count, not the word.
    await page.mouse.move(5, 5);
    await sleep(250);
    await hover('user:4');
    const busy = await card();
    check('a chat with unread messages shows the count', busy && busy.unread === '9 unread', JSON.stringify(busy && busy.unread));

    // A muted chat says so, and says it differently from an unmuted one.
    await page.mouse.move(5, 5);
    await sleep(250);
    await hover('user:3');
    const muted = await card();
    check('a muted chat says exactly "Muted"', muted && muted.muted === 'Muted', JSON.stringify(muted && muted.muted));

    // Typing replaces the row's preview, not the chat's last message. The frame
    // has to carry the sender as well as the conversation: noteTypingPeer returns
    // early without one, so an event that omits user_key leaves the row exactly
    // as it was and the check below would pass without ever testing typing.
    await page.mouse.move(5, 5);
    await sleep(250);
    await page.evaluate(() => {
      window.__unoEvent('typing', { peer_key: 'user:1', user_key: 'user:1', action: 'typing' });
    });
    await sleep(500);
    const rowTyping = await page.evaluate(() => {
      const el = document.querySelector('#chatlist .row[data-peer="user:1"] .row-preview');
      return el && { text: el.textContent.trim(), typing: el.classList.contains('typing') };
    });
    check('the row itself is in the typing state before the card is read',
      rowTyping && rowTyping.typing && /typing/i.test(rowTyping.text), JSON.stringify(rowTyping));

    await hover('user:1');
    const typing = await card();
    check('the card keeps the message typing replaced, and never says typing itself',
      typing && typing.preview === plain.preview && !/typing/i.test(typing.preview),
      JSON.stringify({ card: typing && typing.preview, row: plain.preview }));

    check('hovering a row asks the core for nothing', requests.length === 0, JSON.stringify(requests.slice(0, 3)));

    await page.mouse.move(5, 5);
    await sleep(300);
    check('leaving the row hides the card', (await card()) === null);

    // The card is clamped inside the window by CSS (`max-width: calc(100vw - 24px)`)
    // and by the script's own placement, but this harness does not assert it: at a
    // width narrow enough to matter the list is not laid out the same way, so a
    // row hovered there is not the case a narrow window would really present.
    // Claiming the clamp from an assertion that cannot be reached is worse than
    // saying what is actually checked.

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
