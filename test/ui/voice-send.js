// A voice note has to actually leave the app. The capture half was proved with a
// stubbed `sendAttachment`, which showed a blob reaching the hand-off and never
// that the hand-off was the right shape - and it was not: `sendVoiceNote` passed
// `textSendView`'s return value, a predicate, where the attachment path expects
// a structured destination. Every note was discarded as "the conversation
// changed" before it reached the API.
//
// So this harness stubs only the capture: `getUserMedia` and `MediaRecorder`.
// The send path is the real one, down to `isAttachmentTarget` and the multipart
// POST to /api/upload, and the stub core records what arrived.
//
//   node test/ui/voice-send.js
//
// Self-contained: it serves web/static itself and launches its own browser.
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

const peer = (key, title) => ({
  key, kind: 'user', id: Number(key.split(':')[1]), access_hash: 0, title,
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
});
const FIRST = peer('user:1', 'Karim El Yaagoubi');
const SECOND = peer('user:2', 'Youssef Bouziani');
const PEERS = [FIRST, SECOND];

const message = (peerKey, id, text) => ({
  peer_key: peerKey, msg_id: id, sender_key: peerKey, ts: NOW - 600 + id,
  text, media_kind: '', media_json: '', entities: '', out: false,
  reply_to: 0, edit_ts: 0, reactions: '',
});
const LAST = { 'user:1': message('user:1', 901, 'plain incoming text'), 'user:2': message('user:2', 902, 'second chat') };

const DIALOGS = PEERS.map((entry) => ({
  peer: entry,
  dialog: {
    peer_key: entry.key, pinned: false, unread: 0, top_message: LAST[entry.key].msg_id,
    read_outbox: LAST[entry.key].msg_id, read_inbox: LAST[entry.key].msg_id, folder: 0,
    order_ts: LAST[entry.key].ts, mute_until: 0,
  },
  last: LAST[entry.key],
}));

// The multipart body, parsed the little that is needed: the text fields and the
// byte length of the file part. The app builds this itself, so a field that goes
// missing or a file that never got attached shows up here.
function parseMultipart(body, contentType) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType || '');
  if (!boundary) return null;
  const marker = `--${boundary[1] || boundary[2]}`;
  // latin1 keeps one character per byte, so the file part's length is its byte
  // count without decoding the audio itself.
  const raw = Buffer.isBuffer(body) ? body.toString('latin1') : String(body);
  const fields = {};
  let fileSize = 0;
  for (const chunk of raw.split(marker)) {
    const split = chunk.indexOf('\r\n\r\n');
    if (split === -1) continue;
    const headers = chunk.slice(0, split);
    const name = /name="([^"]+)"/.exec(headers);
    if (!name) continue;
    let value = chunk.slice(split + 4);
    if (value.slice(-2) === '\r\n') value = value.slice(0, -2);
    if (/filename="/.test(headers)) fileSize = value.length;
    else fields[name[1]] = value;
  }
  return { fields, fileSize };
}

function serve() {
  const streams = [];
  const uploads = [];
  const json = (res, obj) => {
    const payload = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': payload.length, 'Cache-Control': 'no-store' });
    res.end(payload);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        caps: { voice: true },
        self: { id: SELF, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: DIALOGS, chat_folders: { filters: [], mute_default: { group: 0 } }, senders: {} });
    }
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || 'user:1';
      const peers = {};
      PEERS.forEach((entry) => { peers[entry.key] = entry; });
      return json(res, { messages: [LAST[key]], peers, read_outbox: 999, read_inbox: 999 });
    }
    if (p === '/api/about') {
      return json(res, { name: 'Uno', version: '0.1.76', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    }
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    if (p === '/test/uploads') return json(res, { uploads });
    if (p === '/api/upload') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const parsed = parseMultipart(Buffer.concat(chunks), req.headers['content-type']);
        uploads.push(parsed || { fields: {}, fileSize: 0 });
        // No message in the reply: this harness is about the request that left
        // the page, not about how a sent message is drawn.
        json(res, { ok: true });
      });
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  server.on('close', () => streams.forEach((s) => s.end()));
  return { server, uploads };
}

// Only capture is faked. Everything after the blob - the destination check, the
// form, the request - is the page's own code.
const CAPTURE = () => {
  window.__tracks = [];
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'fake-mic' }];
  navigator.mediaDevices.getUserMedia = async () => {
    const track = { kind: 'audio', stopped: false, stop() { this.stopped = true; } };
    window.__tracks.push(track);
    return { getTracks: () => [track] };
  };
  window.MediaRecorder = class {
    static isTypeSupported(type) { return type === 'audio/ogg;codecs=opus'; }
    constructor(stream, options) { this.mimeType = (options && options.mimeType) || ''; this.state = 'inactive'; this.listeners = {}; }
    addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      const blob = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: this.mimeType });
      (this.listeners.dataavailable || []).forEach((fn) => fn({ data: blob }));
      (this.listeners.stop || []).forEach((fn) => fn({}));
    }
  };
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,860'],
    defaultViewport: { width: 1200, height: 860 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
    await page.evaluateOnNewDocument(CAPTURE);
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('#btn-mic', { timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector('#btn-mic').hidden, { timeout: 8000 });
    const uploads = () => page.evaluate(async () => (await (await fetch('/test/uploads')).json()).uploads);

    await page.$eval('#confirm-voice', el => el.click());
    await page.click('#btn-mic');
    await page.waitForSelector('#voice-bar:not([hidden])');
    await page.click('#voice-send');
    await page.waitForSelector('#action-confirm[open]');
    check('the microphone is released before confirmation',
      await page.evaluate(() => window.__tracks.every(track => track.stopped)));
    await page.click('#action-confirm-cancel');
    check('declining a recorded note does not upload it', (await uploads()).length === 0);

    // 1. A voice note reaches the API, addressed to the chat it was recorded in.
    await page.evaluate(() => document.querySelector('#btn-silent').click());
    await page.click('#btn-mic');
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    await page.evaluate(() => document.querySelector('#btn-silent').click());
    await sleep(1200);
    await page.click('#voice-send');
    await page.waitForFunction(() => document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    await page.waitForSelector('#action-confirm[open]');
    await page.click('#action-confirm-approve');
    await page.$eval('#confirm-voice', el => el.click());
    await sleep(600);
    const first = await uploads();
    check('a voice note reaches the upload API', first.length === 1, `${first.length} upload(s)`);
    const sent = first[0] || { fields: {}, fileSize: 0 };
    check('it is addressed to the chat it was recorded in', sent.fields.peer === 'user:1', String(sent.fields.peer));
    check('it goes on the audio path', sent.fields.audio === '1', String(sent.fields.audio));
    check('it keeps the silent mode from recording start', sent.fields.silent === '1', String(sent.fields.silent));
    check('it carries the duration the timer showed',
      Number(sent.fields.duration) >= 1, String(sent.fields.duration));
    check('it carries the recorded bytes', sent.fileSize === 6, String(sent.fileSize));
    check('the microphone was released after sending',
      await page.evaluate(() => window.__tracks.every((track) => track.stopped)), 'a track was left open');

    // 2. No destination, no mic: a button drawn where there is nowhere to send
    //    is a dead control, and pressing it would swallow the error.
    await page.evaluate(() => { state.selectMode = true; paintComposerControls(); });
    check('no mic where there is nowhere to send',
      await page.evaluate(() => document.querySelector('#btn-mic').hidden), 'the mic was drawn');
    await page.evaluate(() => { state.selectMode = false; paintComposerControls(); });
    check('the mic comes back when there is a destination again',
      await page.evaluate(() => !document.querySelector('#btn-mic').hidden), 'the mic stayed hidden');

    // 3. Recorded in one chat, then the person leaves it: the bar closes there
    //    and then, and they are told the recording went with it - rather than the
    //    note being dropped silently when they press Send, or posted into a
    //    conversation it was not recorded for.
    await page.click('#btn-mic');
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    await sleep(400);
    await page.evaluate(() => {
      const row = document.querySelector('#chatlist .row[data-peer="user:2"]');
      if (row) row.click();
    });
    let barClosed = true;
    try {
      await page.waitForFunction(() => document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    } catch {
      barClosed = false;
    }
    await sleep(300);
    check('leaving the chat mid-recording closes the recording bar', barClosed, 'the bar stayed up');
    check('the person is told the recording was discarded',
      await page.evaluate(() => [...document.querySelectorAll('#toasts .toast')]
        .some((node) => /discarded/i.test(node.textContent))), 'no message was shown');
    check('nothing is posted into the chat the person navigated to',
      (await uploads()).length === 1, `${(await uploads()).length} upload(s)`);
    check('the microphone is released when the recording is discarded',
      await page.evaluate(() => window.__tracks.every((track) => track.stopped)), 'a track was left open');

    // 4. Two sessions that overlap. The first is stopping when the second
    //    starts, which is the window a shared closure cannot survive: its stop
    //    handler would read the second session's chunks and send them to the
    //    first session's chat, and release the second session's microphone.
    //    Each session's state has to be its own, so the assertion is that the
    //    two are disjoint - not that some guard refused the second start.
    await page.evaluate(() => {
      window.__sessions = [];
      window.MediaRecorder = class {
        static isTypeSupported(type) { return type === 'audio/ogg;codecs=opus'; }
        constructor(stream, options) {
          this.mimeType = (options && options.mimeType) || '';
          this.state = 'inactive';
          this.listeners = {};
          this.index = window.__sessions.length;
          window.__sessions.push(this);
        }
        addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
        start() { this.state = 'recording'; }
        // Deferred on purpose: the harness decides when each event arrives.
        stop() { this.state = 'inactive'; }
        data(bytes) {
          const blob = new Blob([new Uint8Array(bytes)], { type: this.mimeType });
          (this.listeners.dataavailable || []).forEach((fn) => fn({ data: blob }));
        }
        end() { (this.listeners.stop || []).forEach((fn) => fn({})); }
      };
    });
    await page.evaluate(() => {
      const row = document.querySelector('#chatlist .row[data-peer="user:1"]');
      if (row) row.click();
    });
    await sleep(400);
    await page.click('#btn-mic');
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    await page.evaluate(() => document.querySelector('#voice-send').click());
    await page.evaluate(() => {
      const row = document.querySelector('#chatlist .row[data-peer="user:2"]');
      if (row) row.click();
    });
    await sleep(300);
    await page.click('#btn-mic');
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    await page.evaluate(() => window.__sessions[1].data([1, 2, 3, 4, 5]));
    await page.evaluate(() => window.__sessions[0].end());
    await sleep(500);
    await page.evaluate(() => document.querySelector('#voice-send').click());
    await sleep(300);
    await page.evaluate(() => window.__sessions[1].end());
    await sleep(800);
    const overlap = await uploads();
    check('an overlapping pair of sessions sends one note per session that had audio',
      overlap.length === 2, `${overlap.length} upload(s)`);
    check('the note that had audio is sent, with its own bytes',
      overlap[1] && overlap[1].fileSize === 5, String(overlap[1] && overlap[1].fileSize));
    check('it goes to the chat the second session recorded in',
      overlap[1] && overlap[1].fields.peer === 'user:2', String(overlap[1] && overlap[1].fields.peer));
    check('the first session sends none of the second session audio',
      overlap[0] && overlap[0].fileSize !== 5, String(overlap[0] && overlap[0].fileSize));
    check('both microphones are released',
      await page.evaluate(() => window.__tracks.every((track) => track.stopped)), 'a track was left open');

    // 5. A recorder that cannot be built must not leave the microphone open.
    const uploadsBeforeFailedStart = (await uploads()).length;
    await page.evaluate(() => {
      window.MediaRecorder = class { constructor() { throw new Error('no encoder'); } };
    });
    await page.evaluate(() => {
      const row = document.querySelector('#chatlist .row[data-peer="user:1"]');
      if (row) row.click();
    });
    await sleep(400);
    await page.evaluate(() => {
      const mic = document.querySelector('#btn-mic');
      if (mic && !mic.hidden) mic.click();
    });
    await sleep(600);
    check('a recorder that throws leaves no bar',
      await page.evaluate(() => document.querySelector('#voice-bar').hidden), 'the bar stayed up');
    check('a recorder that throws releases the microphone',
      await page.evaluate(() => window.__tracks.every((track) => track.stopped)), 'a track was left open');
    check('nothing was uploaded by the failed start',
      (await uploads()).length === uploadsBeforeFailedStart, `${(await uploads()).length} upload(s)`);

    // 6. The window between pressing record and the microphone opening. The
    //    session is only current once the grant resolves, so a second press in
    //    that window used to open a second microphone and leave the first one
    //    with nothing holding it: no bar, no timer, no way to give it back. The
    //    grant is not instant even when the answer is an immediate allow.
    await page.evaluate(() => {
      window.__tracks = [];
      window.__grants = [];
      window.__requests = 0;
      navigator.mediaDevices.getUserMedia = () => {
        window.__requests += 1;
        return new Promise((resolve) => {
          window.__grants.push(() => {
            const track = { kind: 'audio', stopped: false, stop() { this.stopped = true; } };
            window.__tracks.push(track);
            resolve({ getTracks: () => [track] });
          });
        });
      };
      window.MediaRecorder = class {
        static isTypeSupported(type) { return type === 'audio/ogg;codecs=opus'; }
        constructor(stream, options) { this.mimeType = (options && options.mimeType) || ''; this.state = 'inactive'; this.listeners = {}; }
        addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; }
      };
    });
    await page.evaluate(() => {
      const row = document.querySelector('#chatlist .row[data-peer="user:1"]');
      if (row) row.click();
    });
    await sleep(400);
    await page.evaluate(() => document.querySelector('#btn-mic').click());
    await sleep(150);
    const firstRequests = await page.evaluate(() => window.__requests);
    await page.evaluate(() => document.querySelector('#btn-mic').click());
    await sleep(200);
    const requestsAfterSecondPress = await page.evaluate(() => window.__requests);
    check('a second start while the first is still opening asks for no second microphone',
      firstRequests === 1 && requestsAfterSecondPress === 1,
      `${firstRequests} request(s) then ${requestsAfterSecondPress}`);
    await page.evaluate(() => window.__grants[0]());
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden, { timeout: 6000 });
    check('the recording that was already opening still starts',
      await page.evaluate(() => document.querySelector('#voice-time').textContent === '0:00'),
      'the timer was not painted, so the recording did not start');
    check('exactly one microphone was opened',
      await page.evaluate(() => window.__tracks.length === 1), 'more than one track exists');
    await page.evaluate(() => document.querySelector('#voice-cancel').click());
    await sleep(300);
    check('cancelling that recording releases its microphone',
      await page.evaluate(() => window.__tracks.every((track) => track.stopped)), 'a track was left open');

    // A cancel that arrives while the microphone is still opening is handled in
    // start() - the grant is released the moment it lands - but it cannot be
    // reached from the interface: the bar, and with it the cancel control, only
    // appears once the grant has resolved. It is defence for a direct caller,
    // and it is not asserted here rather than being asserted through a door the
    // page does not have.

    // 7. A permission request that never settles. The user-visible property is
    //    not the abandoned start - nothing is on screen to see - but that the
    //    button works again afterwards. The stub counts its calls, so a second
    //    click that produces a second call is the assertion; without clearing
    //    the in-flight state the second click does nothing at all.
    await page.evaluate(() => {
      window.__tracks = [];
      window.__grants = [];
      window.__requests = 0;
      navigator.mediaDevices.getUserMedia = () => {
        window.__requests += 1;
        return new Promise((resolve) => {
          window.__grants.push(() => {
            const track = { kind: 'audio', stopped: false, stop() { this.stopped = true; } };
            window.__tracks.push(track);
            resolve({ getTracks: () => [track] });
          });
        });
      };
    });
    await page.evaluate(() => document.querySelector('#btn-mic').click());
    // Past the page's own bound. Twelve seconds plus a margin for the timer.
    await sleep(13500);
    const afterBound = await page.evaluate(() => window.__requests);
    await page.evaluate(() => document.querySelector('#btn-mic').click());
    await sleep(400);
    const afterSecondClick = await page.evaluate(() => window.__requests);
    check('after a hung grant the button asks for the microphone again',
      afterBound === 1 && afterSecondClick === 2, `${afterBound} then ${afterSecondClick} request(s)`);
    await page.evaluate(() => window.__grants[0] && window.__grants[0]());
    await sleep(400);
    check('the stream that arrives after the bound is stopped, not dropped',
      await page.evaluate(() => window.__tracks.length === 1 && window.__tracks.every((track) => track.stopped)),
      JSON.stringify(await page.evaluate(() => ({ tracks: window.__tracks.length, stopped: window.__tracks.map((t) => t.stopped) }))));

    // 8. Complete the previous retry, then navigate while a fresh grant is
    // held. A stream delivered for the old view is not permission to start in
    // the new one, even transiently.
    await page.evaluate(() => window.__grants[1]());
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden);
    await page.click('#voice-cancel');
    await page.waitForFunction(() => document.querySelector('#voice-bar').hidden);
    const uploadsBeforeStaleGrant = (await uploads()).length;
    await page.evaluate(() => {
      window.__late = { constructed: 0, started: 0, focus: [] };
      const LateRecorder = window.MediaRecorder;
      window.MediaRecorder = class extends LateRecorder {
        constructor(...args) { super(...args); window.__late.constructed++; }
        start() { window.__late.started++; super.start(); }
      };
      // The timer is observed in the DOM, not by counting a function's calls:
      // a renamed timer would make a name-based counter pass for the wrong
      // reason, while a running timer still writes into #voice-time.
    });
    await page.click('#btn-mic');
    await page.waitForFunction(() => window.__grants.length === 3);
    await page.click('#chatlist .row[data-peer="user:2"]');
    await page.waitForFunction(() => state.active === 'user:2' && attachmentTarget()?.peer === 'user:2');
    await page.focus('#btn-peer-profile');
    await page.evaluate(() => {
      document.addEventListener('focusin', event => window.__late.focus.push(event.target.id));
      window.__grants[2]();
    });
    await page.waitForFunction(() => window.__tracks[2]?.stopped);
    // Wait through the promise continuations and subsequent focus/repaint.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const stale = await page.evaluate(() => ({
      ...window.__late,
      hidden: document.querySelector('#voice-bar').hidden,
      timer: document.querySelector('#voice-time').textContent,
      active: document.activeElement.id,
    }));
    check('a grant for the departed chat releases its stream without constructing or starting a recorder',
      stale.constructed === 0 && stale.started === 0, JSON.stringify(stale));
    // The timer repaints every 200 ms, so a recording that started shows up in
    // #voice-time within a second - whoever paints it, and whatever it is called.
    //
    // Read the next line honestly: this observation did NOT distinguish the
    // buggy build from the fixed one. With the destination guard removed the
    // recorder is constructed and started, and the bar still stays hidden with
    // #voice-time at 0:00, so this check passes on both. The assertions doing
    // the work in this case are `constructed`/`started` above and the focus
    // check below. This one stays because it is cheap and true, not because it
    // is coverage - do not delete the others and trust it.
    const timerLater = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 1200));
      return { hidden: document.querySelector('#voice-bar').hidden, timer: document.querySelector('#voice-time').textContent };
    });
    check('a stale grant leaves the new chat focus, timer, and composer untouched',
      stale.hidden && stale.active === 'btn-peer-profile' && stale.focus.length === 0 &&
      timerLater.hidden && timerLater.timer === stale.timer,
      JSON.stringify({ ...stale, later: timerLater }));
    check('a stale grant never uploads', (await uploads()).length === uploadsBeforeStaleGrant);
    await page.click('#btn-mic');
    await page.waitForFunction(() => window.__grants.length === 4);
    await page.evaluate(() => window.__grants[3]());
    await page.waitForFunction(() => !document.querySelector('#voice-bar').hidden);
    await page.click('#voice-cancel');
    await page.waitForFunction(() => window.__tracks[3]?.stopped);
    check('the new chat can record and cancel after a stale grant',
      await page.evaluate(() => window.__late.started === 1 && document.querySelector('#voice-bar').hidden),
      JSON.stringify(await page.evaluate(() => window.__late)));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
  }
  const failed = results.filter((r) => !r.ok);
  results.forEach((r) => console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${!r.ok && r.detail ? ' :: ' + r.detail : ''}`));
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
