// Scrubbing inside a voice note. The card is a play button with a waveform
// shape drawn on it; pressing it swaps in the audio element, whose own controls
// seek but sit away from the bubble's waveform. This adds a second surface for
// the same element, so the waveform itself becomes the seek control.
//
// What it must not do is as important as what it must: moving the pointer over
// it fetches nothing and plays nothing, and a click sets a position rather than
// starting playback. The audio element stays the source of truth for the
// length and the position, so the harness reads the element, not the drawing.
//
// The fixture is a group chat with two voice notes from two different people,
// because a slider named only by its chat is indistinguishable from the other
// note above it - and a name built after the play button has left the row can
// only ever produce the chat. The clip is thirty seconds of silence served
// here, so the five and ten second steps are pinned instead of clamped.
//
//   node test/ui/audio-scrub.js
//
// Self-contained: it serves web/static and the clip itself, so no stub and no
// fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GROUP = {
  key: 'chat:9', kind: 'group', id: 9, access_hash: 0, title: 'Team Chat',
  photo_id: 0, photo_dc: 0, members: 3, updated_at: 0,
};
const HAMZA = { key: 'user:3', kind: 'user', id: 3, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const YASSINE = { key: 'user:4', kind: 'user', id: 4, access_hash: 0, title: 'Yassine Berrada', username: 'yassineb', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };

// Two fixed times, so the name can be checked against the time drawn on the
// bubble rather than against whatever the clock says now.
const BASE = Date.UTC(2026, 11, 18, 9, 14);
const NOTES = [
  { peer_key: 'chat:9', msg_id: 601, sender_key: 'user:3', ts: Math.floor(BASE / 1000), media_kind: 'voice', media_json: JSON.stringify({ mime: 'audio/wav', size: 4096, duration: 30 }), text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  { peer_key: 'chat:9', msg_id: 602, sender_key: 'user:4', ts: Math.floor(BASE / 1000) + 3600, media_kind: 'voice', media_json: JSON.stringify({ mime: 'audio/wav', size: 4096, duration: 30 }), text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
];

// Thirty seconds of 8-bit silence, built once and served as the clip.
function silence(seconds) {
  const rate = 8000, samples = rate * seconds;
  const buf = Buffer.alloc(44 + samples, 128);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples, 40);
  return buf;
}
const CLIP = silence(30);

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: GROUP,
          dialog: { peer_key: 'chat:9', pinned: false, unread: 0, top_message: 602, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: NOTES[1].ts },
          last: NOTES[1],
        }],
      });
    }
    if (p === '/api/messages') {
      return json(res, {
        messages: NOTES,
        peers: { 'chat:9': GROUP, 'user:3': HAMZA, 'user:4': YASSINE },
        read_outbox: 0, read_inbox: 0,
      });
    }
    if (p === '/api/play') {
      return json(res, { url: `http://127.0.0.1:${res.req.socket.localPort}/clip.wav`, mime: 'audio/wav', size: CLIP.length });
    }
    if (p === '/clip.wav') {
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': CLIP.length });
      return res.end(CLIP);
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') {
      req.on('data', () => {});
      req.on('end', () => json(res, { ok: true }));
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
}

const row = (id) => `#messages .msg[data-id="${id}"]`;
const sel = (id) => ({
  play: `${row(id)} .play.voice`,
  scrub: `${row(id)} .audio-scrub`,
  player: `${row(id)} audio.player`,
  fill: `${row(id)} .audio-scrub .audio-scrub-fill`,
  meta: `${row(id)} .meta`,
});

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      const plays = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('request', (req) => { if (/\/api\/play|clip\.wav/.test(req.url())) plays.push(req.url()); });
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      await page.goto(`http://127.0.0.1:${port}/#peer=chat:9`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      const rtl = lang === 'ar';

      const play = async (id) => {
        await page.click(sel(id).play);
        await page.waitForSelector(sel(id).scrub, { timeout: 10000 });
        await page.waitForFunction((s) => {
          const p = document.querySelector(s);
          return p && Number.isFinite(p.duration) && Math.round(p.duration) === 30;
        }, { timeout: 15000 }, sel(id).player);
        await sleep(250);
      };
      const state = (id) => page.evaluate((s) => {
        const scrub = document.querySelector(s.scrub);
        const player = document.querySelector(s.player);
        return {
          role: scrub.getAttribute('role'),
          min: scrub.getAttribute('aria-valuemin'),
          max: Number(scrub.getAttribute('aria-valuemax')),
          now: Number(scrub.getAttribute('aria-valuenow')),
          text: scrub.getAttribute('aria-valuetext'),
          label: scrub.getAttribute('aria-label'),
          duration: player.duration,
          current: player.currentTime,
          paused: player.paused,
          fill: document.querySelector(s.fill).style.width,
          direction: getComputedStyle(scrub).direction,
        };
      }, sel(id));
      const rowTime = (id) => page.evaluate((s) => (document.querySelector(s)?.textContent || '').trim(), sel(id).meta);

      // 1. Two notes, two names. The name has to say which note this is; a chat
      //    title alone is the same for both and identifies neither.
      await play(601);
      await play(602);
      const first = await state(601);
      const second = await state(602);
      const time601 = (await rowTime(601)).match(/\d{1,2}:\d{2}/)?.[0] || '';
      const time602 = (await rowTime(602)).match(/\d{1,2}:\d{2}/)?.[0] || '';
      check('each slider is named by the sender of its own note',
        first.label.includes('Hamza Amrani') && second.label.includes('Yassine Berrada'),
        `${first.label} | ${second.label}`);
      check('the two notes in one chat are told apart by name', first.label !== second.label,
        `${first.label} | ${second.label}`);
      check('the name carries the time the bubble shows',
        !!time601 && !!time602 && first.label.includes(time601) && second.label.includes(time602),
        `${first.label} (row ${time601}) | ${second.label} (row ${time602})`);

      // 2. The control is a real slider beside the player, sized by the audio.
      check('the waveform becomes a slider next to the player',
        first.role === 'slider' && first.min === '0' && first.max > 0 && !!first.label,
        JSON.stringify({ role: first.role, min: first.min, max: first.max }));
      check('the slider takes its length from the audio element',
        Math.round(first.max) === Math.round(first.duration), `max=${first.max} duration=${first.duration}`);
      check('the slider says where it is in words', /\d+:\d\d \/ \d+:\d\d/.test(first.text), first.text);
      check('the slider follows the window direction',
        first.direction === (rtl ? 'rtl' : 'ltr'), first.direction);

      // 3. Paused, so a click cannot be confused with playback starting.
      await page.evaluate((s) => document.querySelector(s).pause(), sel(601).player);
      await sleep(200);
      const before = await state(601);
      const box = await page.evaluate((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }, sel(601).scrub);
      const requestsBefore = plays.length;
      await page.mouse.move(box.x + box.w * 0.3, box.y + box.h / 2);
      await page.mouse.move(box.x + box.w * 0.7, box.y + box.h / 2);
      await sleep(250);
      const hovered = await state(601);
      check('moving over the slider plays nothing and fetches nothing',
        Math.abs(hovered.current - before.current) < 0.05 && hovered.paused && plays.length === requestsBefore,
        `current ${before.current.toFixed(2)} -> ${hovered.current.toFixed(2)}, paused=${hovered.paused}, requests ${requestsBefore} -> ${plays.length}`);

      // A click four tenths across from the left is four tenths in from the
      // start in a left-to-right window, and six tenths in a right-to-left one.
      const clickedFraction = rtl ? 0.6 : 0.4;
      await page.mouse.click(box.x + box.w * 0.4, box.y + box.h / 2);
      await sleep(300);
      const clicked = await state(601);
      check('a click moves the audio to that position',
        Math.abs(clicked.current - before.duration * clickedFraction) < 0.4,
        `current=${clicked.current.toFixed(2)} expected≈${(before.duration * clickedFraction).toFixed(2)}`);
      check('a click on the waveform does not start playback', clicked.paused, `paused=${clicked.paused}`);

      // 4. The accent sits on the progress edge, which is the side the fill
      //    grows towards - the right in a left-to-right window, the left in a
      //    right-to-left one - not on the fixed end where it would read as the
      //    wrong position.
      const edge = await page.evaluate((s) => {
        const fill = document.querySelector(s.fill);
        const track = document.querySelector(s.scrub);
        const f = fill.getBoundingClientRect(), t = track.getBoundingClientRect();
        const cs = getComputedStyle(fill);
        return {
          fillLeft: f.left, fillRight: f.right, trackLeft: t.left, trackRight: t.right,
          trackWidth: t.width, borderLeft: cs.borderLeftWidth, borderRight: cs.borderRightWidth,
          direction: getComputedStyle(track).direction,
        };
      }, sel(601));
      const fraction = clicked.current / clicked.duration;
      const progressX = rtl
        ? edge.trackRight - edge.trackWidth * fraction
        : edge.trackLeft + edge.trackWidth * fraction;
      check('the accent sits on the progress edge, not the fixed end',
        rtl
          ? Math.abs(edge.fillLeft - progressX) < 4 && edge.borderLeft === '2px' && edge.borderRight === '0px'
          : Math.abs(edge.fillRight - progressX) < 4 && edge.borderRight === '2px' && edge.borderLeft === '0px',
        JSON.stringify(edge));

      // 5. Keyboard seeking, in the direction the window reads.
      await page.focus(sel(601).scrub);
      await page.keyboard.press('Home');
      await sleep(200);
      const home = await state(601);
      check('Home takes the audio back to the start', home.current < 0.2 && home.paused,
        `current=${home.current.toFixed(2)} paused=${home.paused}`);
      const forwardKey = rtl ? 'ArrowLeft' : 'ArrowRight';
      const backKey = rtl ? 'ArrowRight' : 'ArrowLeft';
      await page.keyboard.press(forwardKey);
      await sleep(200);
      const step1 = await state(601);
      check(rtl ? 'the left arrow moves forward five seconds in a right-to-left window'
        : 'the right arrow moves forward five seconds in a left-to-right window',
      Math.abs(step1.current - 5) < 0.4 && step1.paused, `current=${step1.current.toFixed(2)}`);
      await page.keyboard.press(forwardKey);
      await sleep(200);
      const step2 = await state(601);
      check('a second press moves another five seconds', Math.abs(step2.current - 10) < 0.4,
        `current=${step2.current.toFixed(2)}`);
      await page.keyboard.press('PageUp');
      await sleep(200);
      const pageUp = await state(601);
      check('PageUp moves ten seconds', Math.abs(pageUp.current - 20) < 0.4, `current=${pageUp.current.toFixed(2)}`);
      await page.keyboard.press('PageDown');
      await sleep(200);
      const pageDown = await state(601);
      check('PageDown moves ten seconds back', Math.abs(pageDown.current - 10) < 0.4,
        `current=${pageDown.current.toFixed(2)}`);
      await page.keyboard.press(backKey);
      await sleep(200);
      const back = await state(601);
      check('the opposite arrow moves back five seconds', Math.abs(back.current - 5) < 0.4,
        `current=${back.current.toFixed(2)}`);
      await page.keyboard.press('End');
      await sleep(250);
      const end = await state(601);
      check('End takes the audio to its end', Math.abs(end.current - end.duration) < 0.3,
        `current=${end.current.toFixed(2)} duration=${end.duration}`);

      // 6. A cancelled pointer leaves the audio where it actually was.
      await page.focus(sel(601).scrub);
      await page.keyboard.press('Home');
      await page.keyboard.press(forwardKey);
      await sleep(250);
      const committed = await page.evaluate((s) => document.querySelector(s).currentTime, sel(601).player);
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, clientX: r.left + r.width * 0.8, clientY: r.top + 4 }));
        el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 11, clientX: r.left + r.width * 0.95, clientY: r.top + 4 }));
        el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 11 }));
      }, sel(601).scrub);
      await sleep(300);
      const cancelled = await state(601);
      check('a cancelled pointer puts the marker back where the audio is',
        Math.abs(cancelled.current - committed) < 0.2 && Math.abs(cancelled.now - cancelled.current) <= 1,
        `committed=${committed.toFixed(2)} current=${cancelled.current.toFixed(2)} now=${cancelled.now}`);

      check(`no uncaught page errors (${lang})`, errors.length === 0, errors.slice(0, 2).join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
