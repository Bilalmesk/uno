// A chat row has to answer three questions the way every other Telegram client
// answers them: who spoke, what they sent, and whether something is waiting in
// that chat. Before this change a row answered none of them well — a group
// preview never named its speaker, a muted chat looked identical to a chat you
// chose to follow, a chat you marked unread carried no badge even though the
// chat menu counts it as unread, an unsent draft was invisible until you opened
// the chat, and typing only ever showed in the chat you already had open.
//
// It also checks the Arabic half. These strings are painted after boot, so
// applyLocale never sees them: they reach Arabic only if t() is called and the
// identical English sentence is a key in the table.
//
//   node test/ui/chat-row-legibility.js
//
// Self-contained, the way contract.js is: it serves web/static itself, so no
// Python stub and no fixed port. The typing state is driven by a real SSE frame
// rather than by calling an internal function, so the event path is exercised.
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
  peer('chat:3', 'Build crew', 'chat', { group: true }),
  peer('user:5', 'Youssef Bouziani', 'user'),
  peer('channel:7', 'Series Channel', 'channel'),
  peer('user:8', 'Quiet Group', 'chat', { group: true }),
  peer('user:9', 'Marked Chat', 'user'),
  peer('user:10', 'Mentioned In', 'chat', { group: true }),
  peer('user:11', 'Drafted Chat', 'user'),
  peer('user:12', 'Typing Chat', 'user'),
  peer('user:13', 'Photo Chat', 'user'),
  peer('channel:14', 'Large team', 'channel', { group: true }),
  peer('chat:15', 'Mention with count', 'chat'),
  peer('chat:16', 'Unknown sender', 'chat'),
];

const message = (peerKey, id, text, extra = {}) => ({
  peer_key: peerKey, msg_id: id, sender_key: extra.sender_key || peerKey, ts: NOW - 600 + id,
  text, media_kind: extra.media_kind || '', media_json: extra.media_json || '',
  entities: '', out: Boolean(extra.out), reply_to: 0, edit_ts: 0, reactions: '',
});

const LAST = {
  'user:1': message('user:1', 901, 'plain incoming text'),
  'channel:14': message('channel:14', 914, 'my group post', { out: true }),
  'chat:15': message('chat:15', 915, 'read this now'),
  'chat:16': message('chat:16', 916, 'no guessed name', { sender_key: 'user:404' }),
  'user:2': message('user:2', 902, 'plain outgoing text', { out: true }),
  // A group row must name the speaker. One row is not one person.
  'chat:3': message('chat:3', 903, 'the build is green again', { sender_key: 'user:5' }),
  // A channel post is written by the channel, so naming the channel inside its
  // own row would read as a mistake.
  'channel:7': message('channel:7', 904, 'season two is up', { out: true }),
  'user:8': message('user:8', 905, 'a muted conversation'),
  'user:9': message('user:9', 906, 'marked unread by hand'),
  'user:10': message('user:10', 907, 'mentioned here'),
  'user:11': message('user:11', 908, 'the last thing they said'),
  'user:12': message('user:12', 909, 'the last thing they said here'),
  'user:13': message('user:13', 910, 'a caption', { media_kind: 'photo', media_json: '{"kind":"photo","photo_id":910}' }),
};

// user:5 is a group member, not a chat: it is cached so the group preview can
// name its speaker, and it gets no row of its own.
const DIALOGS = PEERS.filter((p) => LAST[p.key]).map((p) => ({
  peer: p,
  dialog: {
    peer_key: p.key, pinned: false, unread: 0, top_message: LAST[p.key].msg_id,
    read_outbox: LAST[p.key].msg_id, read_inbox: LAST[p.key].msg_id, folder: 0,
    order_ts: LAST[p.key].ts,
    ...(p.key === 'user:8' ? { mute_until: NOW + 3600 } : {}),
    ...(p.key === 'user:9' ? { unread_mark: true } : {}),
    ...(p.key === 'user:10' ? { unread_mentions: 2 } : {}),
    ...(p.key === 'chat:15' ? { unread_mentions: 1, unread: 5 } : {}),
    ...(p.key === 'chat:3' ? { mute_until: 0 } : {}),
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
    // Mirrors what handleDialogs actually sends: the peer behind each dialog's
    // last message, because a group row names its speaker and the list is
    // painted before that group's history is ever opened.
    if (p === '/api/dialogs') {
      const senders = {};
      const byKey = {};
      PEERS.forEach((entry) => { byKey[entry.key] = entry; });
      Object.values(LAST).forEach((m) => {
        if (m.sender_key && m.sender_key !== m.peer_key && byKey[m.sender_key]) senders[m.sender_key] = byKey[m.sender_key];
      });
      return json(res, { dialogs: DIALOGS, chat_folders: { filters: [], mute_default: { group: NOW + 3600 } }, ...(Object.keys(senders).length ? { senders } : {}) });
    }
    if (p === '/api/messages') {
      // A message page carries the peers its senders resolve to, exactly as the
      // core does, which is how a group row can name someone who is not itself
      // a chat.
      const peers = {};
      peers['user:1'] = PEERS[0]; // History cannot supply the group speaker for us.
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
    // Push a real named SSE frame, so typing is driven the way Telegram drives
    // it rather than by reaching into the page.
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

// One read of the row for a peer: its preview text, its classes and the markers
// it carries.
const row = (page, peerKey) => page.evaluate((key) => {
  const el = document.querySelector(`#chatlist .row[data-peer="${key}"]`);
  if (!el) return null;
  const preview = el.querySelector('.row-preview');
  // The bell itself is the chat list's own mute marker; this checks the row
  // carries it, not which element draws it.
  const mark = el.querySelector('.muted-icon');
  return {
    preview: preview ? preview.textContent : null,
    classes: [...el.classList],
    previewClasses: preview ? [...preview.classList] : [],
    mutedMark: mark ? { label: mark.getAttribute('aria-label') } : null,
    dot: el.querySelector('.row-dot') ? { label: el.querySelector('.row-dot').getAttribute('aria-label') } : null,
    mention: el.querySelector('.badge.mention') ? { text: el.querySelector('.badge.mention').textContent } : null,
    badge: el.querySelector('.badge:not(.mention)') ? el.querySelector('.badge:not(.mention)').textContent : null,
  };
}, peerKey);

async function open(browser, port, { lang, drafts } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
  await page.evaluateOnNewDocument((seed, language) => {
    if (language) localStorage.setItem('uno-lang', language);
    for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
  }, drafts || {}, lang || null);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#chatlist .row[data-peer]', { timeout: 8000 });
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

    // 1. Who spoke.
    const incoming = await row(page, 'user:1');
    check('a private chat does not repeat the person the chat is already named after',
      incoming && incoming.preview === 'plain incoming text', incoming && incoming.preview);
    const outgoing = await row(page, 'user:2');
    check('your own message in a private chat is marked as yours',
      outgoing && outgoing.preview === 'You: plain outgoing text', outgoing && outgoing.preview);
    const group = await row(page, 'chat:3');
    check('a group preview names the speaker',
      group && group.preview === 'Youssef Bouziani: the build is green again', group && group.preview);
    const channel = await row(page, 'channel:7');
    check('a channel post is not labelled with a bare "You" inside its own channel',
      channel && channel.preview === 'season two is up', channel && channel.preview);

    check('a megagroup retains the outgoing prefix even without a sender key',
      (await row(page, 'channel:14')).preview === 'You: my group post');
    check('never invent a missing speaker', (await row(page, 'chat:16')).preview === 'no guessed name');
    const combined = await row(page, 'chat:15');
    check('a mention remains visible next to the unread count', combined.mention?.text === '@' && combined.badge === '5');
    check('a group inherits the default mute unless explicitly unmuted', combined.mutedMark?.label === 'Muted' && !group.mutedMark);

    // 2. Mute has to be visible.
    const muted = await row(page, 'user:8');
    check('a muted chat looks muted',
      muted && muted.classes.includes('muted') && muted.mutedMark && muted.mutedMark.label === 'Muted',
      muted ? `${muted.classes.join(' ')} mark=${JSON.stringify(muted.mutedMark)}` : 'no row');
    const notMuted = await row(page, 'chat:3');
    check('a chat that is not muted carries no mute mark',
      notMuted && !notMuted.mutedMark, notMuted && String(notMuted.mutedMark));

    // 3. A manual unread mark and a mention are states, not counts.
    const marked = await row(page, 'user:9');
    check('a chat marked unread shows a mark',
      marked && marked.dot && marked.dot.label === 'Marked as unread', JSON.stringify(marked && marked.dot));
    const mentioned = await row(page, 'user:10');
    check('a chat where you were mentioned says so',
      mentioned && mentioned.mention && mentioned.mention.text === '@', JSON.stringify(mentioned && mentioned.mention));

    // 4. An unsent draft is visible before you open the chat. Written the way a
    //    person writes one: open the chat, type, then leave for another chat.
    await page.click('#chatlist .row[data-peer="user:11"]');
    await page.waitForFunction(() => !document.querySelector('#chat-pane').hidden, { timeout: 6000 });
    await page.type('#composer', 'half-written note');
    await sleep(600); // the draft save is debounced
    await page.click('#chatlist .row[data-peer="user:1"]');
    await sleep(500);
    const drafted = await row(page, 'user:11');
    check('an unsent draft shows in the row',
      drafted && drafted.preview.startsWith('Draft: ') && drafted.previewClasses.includes('draft'),
      drafted ? `${drafted.previewClasses.join(' ')} | ${drafted.preview}` : 'no row');
    check('a draft does not erase what the other person last said',
      drafted && drafted.preview.includes('the last thing they said'), drafted && drafted.preview);
    // Clearing the composer takes the marker away again.
    await page.click('#chatlist .row[data-peer="user:11"]');
    await sleep(400);
    await page.evaluate(() => { const box = document.querySelector('#composer'); box.value = ''; box.dispatchEvent(new Event('input')); });
    await sleep(600);
    await page.click('#chatlist .row[data-peer="user:1"]');
    await sleep(500);
    const cleared = await row(page, 'user:11');
    check('a draft that has been cleared stops marking the row',
      cleared && !cleared.preview.startsWith('Draft:'), cleared && cleared.preview);

    // 5. Typing in a chat you are not looking at, driven by a real SSE frame.
    const before = await row(page, 'user:12');
    const stableRow = await page.$('#chatlist [data-peer="user:1"]');
    await stableRow.focus();
    const pushed = await page.evaluate(async (peerKey) => {
      const response = await fetch(`/test/push?name=typing&data=${encodeURIComponent(JSON.stringify({ user_key: peerKey, action: 'typing' }))}`);
      return (await response.json()).pushed;
    }, 'user:12');
    await sleep(500);
    const typing = await row(page, 'user:12');
    check('typing reaches a chat list that is not showing that chat',
      pushed > 0 && typing.preview === 'typing…' && typing.previewClasses.includes('typing'),
      `pushed to ${pushed} stream(s); preview=${typing.preview}`);
    check('typing replaces the preview instead of crowding beside it',
      before.preview !== typing.preview, `${before.preview} → ${typing.preview}`);
    check('a typing notification preserves other rows, keyboard focus and archive controls',
      await stableRow.evaluate(el => el.isConnected && el === document.activeElement && !!el.querySelector('[data-row-archive]')));
    const recording = await page.evaluate(async (peerKey) => {
      await fetch(`/test/push?name=typing&data=${encodeURIComponent(JSON.stringify({ user_key: peerKey, action: 'recording' }))}`);
      return true;
    }, 'user:12');
    await sleep(400);
    const rec = await row(page, 'user:12');
    check('a voice recording is named as one', recording && rec.preview === 'recording a voice message…', rec.preview);
    await page.evaluate(async (peerKey) => {
      await fetch(`/test/push?name=typing&data=${encodeURIComponent(JSON.stringify({ user_key: peerKey, action: 'cancel' }))}`);
      return true;
    }, 'user:12');
    await sleep(400);
    const ended = await row(page, 'user:12');
    check('typing clears and the real preview comes back',
      ended.preview === 'the last thing they said here', ended.preview);

    // 6. Typing is a fact about a conversation and a speaker inside it. The
    //    event carries both; keying the row by the speaker put a group's
    //    typing on that person's private chat, and let one speaker's cancel
    //    clear another speaker.
    const push = (payload) => page.evaluate(async (data) => {
      const response = await fetch(`/test/push?name=typing&data=${encodeURIComponent(JSON.stringify(data))}`);
      return (await response.json()).pushed;
    }, payload);
    const groupBefore = await row(page, 'chat:3');
    await push({ peer_key: 'chat:3', user_key: 'user:12', action: 'typing' });
    await sleep(400);
    const groupTyping = await row(page, 'chat:3');
    const senderPrivate = await row(page, 'user:12');
    check('a group typing event marks the group row',
      groupTyping.preview === 'typing…' && groupTyping.previewClasses.includes('typing'), groupTyping.preview);
    check('and not the speaker\'s private chat',
      senderPrivate.preview === 'the last thing they said here' && !senderPrivate.previewClasses.includes('typing'),
      senderPrivate.preview);

    await push({ peer_key: 'chat:3', user_key: 'user:13', action: 'typing' });
    await sleep(400);
    const both = await row(page, 'chat:3');
    check('two speakers in one conversation are named as several',
      both.preview === 'several people are typing…', both.preview);

    await push({ peer_key: 'chat:3', user_key: 'user:12', action: 'cancel' });
    await sleep(400);
    const oneLeft = await row(page, 'chat:3');
    check('one speaker stopping leaves the other speaker\'s indicator',
      oneLeft.preview === 'typing…' && oneLeft.previewClasses.includes('typing'), oneLeft.preview);

    await push({ peer_key: 'chat:3', user_key: 'user:13', action: 'cancel' });
    await sleep(400);
    const noneLeft = await row(page, 'chat:3');
    check('the last speaker stopping clears the row',
      noneLeft.preview === groupBefore.preview && !noneLeft.previewClasses.includes('typing'),
      `${noneLeft.preview} vs ${groupBefore.preview}`);

    // Interleaved events must not let a second speaker extend the first timer.
    const pushTyping = key => page.evaluate(async key => {
      await fetch('/test/push?name=typing&data=' + encodeURIComponent(JSON.stringify({ user_key: key, action: 'typing' })));
    }, key);
    await pushTyping('user:12');
    await page.waitForSelector('#chatlist [data-peer="user:12"] .typing', { timeout: 2000 });
    await sleep(2200);
    await pushTyping('user:1');
    await page.waitForSelector('#chatlist [data-peer="user:12"] .typing', { hidden: true, timeout: 4300 });
    check('each speaker has an independent expiry', (await row(page, 'user:1')).preview === 'typing…' &&
      (await row(page, 'user:12')).preview === before.preview);
    await page.evaluate(() => handleEvent('peer_deleted', { peer_key: 'user:5' }));
    check('deleting a speaker with no dialog also clears their group preview name',
      (await row(page, 'chat:3')).preview === 'Deleted Account: the build is green again');
    await page.evaluate(() => handleEvent('state', { ...state.status, self: { id: 86753 } }));
    // A switch retires the previous account's rows and refetches the list, so the
    // row has to be waited for before it is read: reading it at once measures the
    // gap rather than what the row says, and throws on a null row. The assertion
    // is unchanged - the old account's typing text must not follow into the new
    // account's list.
    let afterSwitch = null;
    try {
      await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { timeout: 5000 });
      afterSwitch = await row(page, 'user:1');
    } catch (e) {
      afterSwitch = null;
    }
    check('typing state cannot transfer to a new account',
      !!afterSwitch && afterSwitch.preview === incoming.preview,
      afterSwitch ? afterSwitch.preview : 'the row did not come back after the account switch');

    // 6. Arabic. These are painted after boot, so they only reach Arabic if t()
    //    is called and the identical English sentence is a key in the table.
    await page.close();
    const ar = await open(browser, port, { lang: 'ar', drafts: { 'uno-draft:user:11': 'ملاحظة' } });
    const arOut = await row(ar.page, 'user:2');
    const arGroup = await row(ar.page, 'chat:3');
    const arPhoto = await row(ar.page, 'user:13');
    const arDraftRow = await row(ar.page, 'user:11');
    const arMarked = await row(ar.page, 'user:9');
    const arMuted = await row(ar.page, 'user:8');
    check('the outgoing marker is Arabic', /أنت:/.test(arOut.preview), arOut.preview);
    check('the draft marker is Arabic', arDraftRow.preview.startsWith('مسودة:'), arDraftRow.preview);
    check('a photo preview is labelled in Arabic', /صورة/.test(arPhoto.preview), arPhoto.preview);
    check('the unread mark is announced in Arabic', arMarked.dot && arMarked.dot.label === 'معلَّم كغير مقروء', JSON.stringify(arMarked.dot));
    check('the mute mark is announced in Arabic', arMuted.mutedMark && arMuted.mutedMark.label === 'مكتومة', JSON.stringify(arMuted.mutedMark));
    check('a group preview keeps the speaker name untranslated',
      /Youssef Bouziani/.test(arGroup.preview), arGroup.preview);
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0,
      [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();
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
