// A read confirmation must survive a chat-list reply that was already in
// flight, must move the chat's cursor even when our copy of the chat is already
// past it, and must move the divider in the open chat.
//
//   node test/ui/unread-read-confirm.js
//
// Self-contained like chat-list-paging.js: it serves web/static itself, so no
// Python stub and no fixed port. Every /api/dialogs reply after the first on a
// page is held for 800ms and carries the count it read before the read
// happened, which is the window the confirmation lands in.
//
// Before the fix, three things went wrong, all of them one design mistake: the
// page kept the read cursor in two places and treated a reply it asked for
// before the read as newer than the read itself.
//   1. The reply rebuilt the row from its own older count, and the read was
//      never replayed, so the badge came back (his 99+).
//   2. A confirmation whose limit was behind the page's own newest message was
//      dropped whole, cursor included, so a chat the reader was looking at kept
//      its badge and every later arrival counted against a cursor that never
//      moved. That is the ratchet: the count only goes up.
//   3. The "Unread messages" divider was drawn from a cursor nothing updated, so
//      it stayed above bubbles the person had already read.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = (key, title) => ({
  key, kind: 'user', id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
});

const BUSY = peer('user:4', 'Busy Chat');
const QUIET = peer('user:5', 'Quiet Chat');

const message = (peerKey, id, text, ts) => ({
  peer_key: peerKey, msg_id: id, sender_key: peerKey, ts,
  text, media_kind: '', media_json: '', entities: '',
  out: false, reply_to: 0, edit_ts: 0, reactions: '',
});

// The busy chat: 120 unread, one message read. His 99+.
const BUSY_MESSAGES = [901, 902, 903, 904].map((id, i) => message('user:4', id, `waiting ${id}`, NOW - 400 + i * 10));
const BUSY_LAST = BUSY_MESSAGES[BUSY_MESSAGES.length - 1];
const QUIET_MESSAGES = [message('user:5', 700, 'nothing waiting', NOW - 900)];

// The reply the page asked for before the read happened. It never learns about
// the read, because that is what a reply in flight looks like.
const SNAPSHOT = {
  dialogs: [
    {
      peer: BUSY,
      dialog: {
        peer_key: 'user:4', pinned: false, unread: 120, top_message: 904,
        read_outbox: 904, read_inbox: 1, folder: 0, order_ts: BUSY_LAST.ts,
      },
      last: BUSY_LAST,
    },
    {
      peer: QUIET,
      dialog: {
        peer_key: 'user:5', pinned: false, unread: 0, top_message: 700,
        read_outbox: 700, read_inbox: 700, folder: 0, order_ts: NOW - 900,
      },
      last: QUIET_MESSAGES[0],
    },
  ],
  chat_folders: { filters: [] },
};

function serve() {
  const streams = [];
  const json = (res, obj) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  let dialogsOnThisPage = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      dialogsOnThisPage = 0;
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      // The first reply paints the list. Every later one is held, so a
      // confirmation can land while it is in flight.
      dialogsOnThisPage += 1;
      if (dialogsOnThisPage === 1) return json(res, SNAPSHOT);
      return void setTimeout(() => json(res, SNAPSHOT), 800);
    }
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || 'user:4';
      const messages = key === 'user:4' ? BUSY_MESSAGES : QUIET_MESSAGES;
      return json(res, {
        messages,
        peers: { [key]: key === 'user:4' ? BUSY : QUIET },
        read_outbox: messages[messages.length - 1].msg_id,
        read_inbox: key === 'user:4' ? 1 : 700,
      });
    }
    if (p === '/api/read' || p === '/api/read-partial') return json(res, {});
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      streams.push(res);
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
  const push = (name, payload) => {
    for (const stream of streams) stream.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  return { server, push };
}

const readConfirmed = (limit) => ({
  peer_key: 'user:4', read_through: limit, read_inbox: limit, unread: 0, unread_mark: false,
});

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
  let failed = true;
  try {
    const errors = [];
    const open = async (hash) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(`http://127.0.0.1:${port}/${hash}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chatlist .row[data-peer="user:4"] .badge');
      await sleep(500);
      return page;
    };
    const badgeOf = (page) => page.evaluate(() => {
      const el = document.querySelector('#chatlist .row[data-peer="user:4"]')?.querySelector('.badge');
      return el ? el.textContent.trim() : '';
    });
    const divider = (page) => page.evaluate(() => !!document.querySelector('#messages .divider.unread'));

    // A reply in flight must not put back the count it read before the read.
    const quiet = await open('#peer=user:5');
    check('the busy chat starts with 120 unread', (await badgeOf(quiet)) === '99+', await badgeOf(quiet));
    app.push('dialogs', null);
    await sleep(150);
    app.push('dialog_meta', readConfirmed(904));
    await sleep(1400);
    check('a read confirmation survives the chat-list reply that was already in flight',
      (await badgeOf(quiet)) === '', await badgeOf(quiet));

    // The cursor moved, so one arrival is one unread, not a recount of 120.
    app.push('message', { peer_key: 'user:4', message: message('user:4', 905, 'one more', NOW) });
    await sleep(300);
    check('the first arrival after the read counts once', (await badgeOf(quiet)) === '1', await badgeOf(quiet));

    // A confirmation that stops behind a message which arrived afterwards is
    // not evidence that message was read, so it does not clear its count.
    app.push('dialog_meta', readConfirmed(904));
    await sleep(300);
    check('a confirmation behind a later arrival keeps that arrival unread',
      (await badgeOf(quiet)) === '1', await badgeOf(quiet));

    // The order things happened is the order they are replayed in. Here a read
    // lands while the list reply is in flight, and an arrival follows it: the
    // badge is that one arrival. Replaying every message and then every read put
    // the arrival first, and the read then looked like it was behind it, so the
    // count it carried stood - the snapshot's 120.
    app.push('dialogs', null);
    await sleep(120);
    app.push('dialog_meta', readConfirmed(905));
    app.push('message', { peer_key: 'user:4', message: message('user:4', 906, 'after the read', NOW) });
    await sleep(1400);
    check('a read then an arrival, replayed in the order they happened, leaves one unread',
      (await badgeOf(quiet)) === '1', await badgeOf(quiet));

    // The other interleaving, so the fix cannot be one that only ever reads then
    // writes: the arrival came first and the read covers it, so nothing is left.
    app.push('dialogs', null);
    await sleep(120);
    app.push('message', { peer_key: 'user:4', message: message('user:4', 907, 'before the read', NOW) });
    app.push('dialog_meta', readConfirmed(907));
    await sleep(1400);
    check('an arrival then a read that covers it leaves nothing unread',
      (await badgeOf(quiet)) === '', await badgeOf(quiet));
    await quiet.close();

    // The reader is in the chat and a message lands between the read and its
    // confirmation, so our copy of the chat is already past the confirmed
    // limit. The confirmation still owns the cursor and the badge.
    const busy = await open('#peer=user:4');
    await busy.waitForSelector('#messages .msg');
    await sleep(400);
    check('the open chat draws the unread divider before anything is read', await divider(busy));
    app.push('message', { peer_key: 'user:4', message: message('user:4', 905, 'landed while reading', NOW) });
    // A message the reader sent past the cursor is not unread work for them: the
    // page never counts its own messages, and neither may this count.
    app.push('message', { peer_key: 'user:4', message: { ...message('user:4', 906, 'my own reply', NOW), out: true } });
    await sleep(300);
    check('the badge stands while the reader is in the chat', (await badgeOf(busy)) === '99+', await badgeOf(busy));
    app.push('dialog_meta', readConfirmed(904));
    await sleep(400);
    // A confirmation for message X marks read everything up to X and nothing
    // after it. Message 905 arrived after the read was asked for, so it stays
    // unread and the badge is the one message past the cursor - not the 99+ it
    // was, and not zero. This row used to assert zero, because the old rule was
    // "the chat is open, so the arrival is read"; that rule is what let an old
    // confirmation wipe the count for messages the reader had not seen.
    check('a confirmation behind our own newest message leaves that message counted',
      (await badgeOf(busy)) === '1', await badgeOf(busy));
    // The other half of the same rule: where the only thing past the cursor is
    // the reader's own reply and the cache holds that newest row, the count we can
    // see is a real zero and the badge goes. A rule that only ever recounts a
    // count it can see above zero would leave this one standing forever.
    await busy.evaluate(() => {
      const row = state.dialogs.find((d) => d.peer.key === 'user:4').dialog;
      Object.assign(row, { top_message: 906, unread: 2, read_inbox: 904 });
    });
    app.push('dialog_meta', readConfirmed(905));
    await sleep(400);
    await busy.evaluate(() => renderDialogs());
    await sleep(150);
    check('a confirmation clears the count when the cache can vouch for a zero',
      (await badgeOf(busy)) === '', await badgeOf(busy));
    // Where something past the cursor is in the cache but the row's newest id is
    // not (a send in flight), the count we can see is the answer: one arrival
    // past the read, not the standing count.
    app.push('message', { peer_key: 'user:4', message: message('user:4', 907, 'one more again', NOW) });
    await sleep(300);
    await busy.evaluate(() => {
      const row = state.dialogs.find((d) => d.peer.key === 'user:4').dialog;
      Object.assign(row, { top_message: 2147483000, unread: 99, read_inbox: 905 });
    });
    app.push('dialog_meta', readConfirmed(905));
    await sleep(400);
    await busy.evaluate(() => renderDialogs());
    await sleep(150);
    check('a confirmation recounts what the cache can see past the cursor',
      (await badgeOf(busy)) === '1', await badgeOf(busy));
    // The cache can only answer the count where it holds the chat's newest
    // message. A send still in flight carries a placeholder id, so a real arrival
    // is read as a replay and never reaches the cache; a confirmation then has
    // nothing to count, and answering zero there drops a badge it never covered.
    await busy.evaluate(() => {
      const row = state.dialogs.find((d) => d.peer.key === 'user:4').dialog;
      Object.assign(row, { top_message: 2147483000, unread: 4, read_inbox: 907 });
    });
    app.push('dialog_meta', readConfirmed(907));
    await sleep(400);
    // Redraw, because the count this row is about is the one the list will show
    // next: the event itself only asks for a redraw when a field it owns changes.
    await busy.evaluate(() => renderDialogs());
    await sleep(150);
    check('a confirmation behind a newest message the cache cannot see keeps the count',
      (await badgeOf(busy)) === '4', await badgeOf(busy));
    app.push('dialog_meta', readConfirmed(907));
    await sleep(400);
    check('the unread divider goes when the read is confirmed', !(await divider(busy)));
    await busy.close();

    check('the page threw no errors', errors.length === 0, errors.join(' | '));
    failed = results.some((r) => !r.ok);
  } finally {
    await browser.close();
    app.server.close();
  }

  for (const r of results) console.log(`${r.ok ? 'ok' : 'FAIL'} ${r.name}${r.detail ? ` :: ${r.detail}` : ''}`);
  console.log(failed ? 'FAILED' : 'passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
