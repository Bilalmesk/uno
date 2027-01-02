// The audio player in a bubble. A voice note used to draw a wave made from its
// id and length, and pressing play put the browser's own player under it, so the
// shape, the sound and the position were three different things.
//
// This checks the four claims the player makes, each of which can fail on its
// own:
//   - the bars are the peaks stored with the message, and a note with none draws
//     no bars at all;
//   - a silence stored as zeroes reads flat;
//   - the playhead follows the sound while it plays, and a drag moves it without
//     the sound fighting it back;
//   - the two clocks read elapsed and remaining, and they add up.
//
// It also checks the two sides: the sender's own bubble draws the same component
// with its own colours, and the whole card is the same height and the same tap
// target in Arabic as in English, at the wide window and the narrow one.
//
// The clip served here is thirty seconds of silence, and the peaks are not. That
// is the point: a wave drawn from the sound would be flat, and these bars are
// tall where the stored peaks are tall.
//
//   node test/ui/audio-player.js
//
// Self-contained: it serves web/static and the clip itself, so no stub and no
// fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The peaks Telegram stores on a voice note: documentAttributeAudio.waveform,
// one byte per slice, each 0..31. 63 slices is what a note from Telegram's own
// clients carries; the card draws as many bars as it has room for and samples
// these down to fit.
function waveform(values) {
  return Buffer.from(values).toString('base64');
}
// A note that swells to one peak three quarters of the way through and falls
// away: asymmetric on purpose, so a wave drawn from the wrong end of the stored
// array, or from the id, is a different picture.
const LOUD_OFF_CENTRE = Array.from({ length: 63 }, (_, i) => {
  const x = (i - 40) / 14;
  return Math.round(Math.max(0, 1 - x * x) * 31);
});
const SILENT = new Array(63).fill(0);

const GROUP = {
  key: 'chat:9', kind: 'group', id: 9, access_hash: 0, title: 'Team Chat',
  photo_id: 0, photo_dc: 0, members: 3, updated_at: 0,
};
const HAMZA = { key: 'user:3', kind: 'user', id: 3, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const SELF = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Bilal', username: 'Bilalmesk', photo_id: 0, photo_dc: 0, bot: false, self: true, verified: false, updated_at: 0 };

const BASE = Date.UTC(2026, 11, 22, 9, 14);
const at = (i) => Math.floor(BASE / 1000) + i * 60;
const NOTES = [
  // Incoming, with the peaks Telegram sent with it.
  { peer_key: 'chat:9', msg_id: 601, sender_key: 'user:3', ts: at(0), media_kind: 'voice', out: false,
    media_json: JSON.stringify({ mime: 'audio/ogg', size: 4096, duration: 30, waveform: waveform(LOUD_OFF_CENTRE) }), text: '', reply_to: 0, edit_ts: 0, reactions: '' },
  // His own, stored silent: the flat one.
  { peer_key: 'chat:9', msg_id: 602, sender_key: 'user:1', ts: at(1), media_kind: 'voice', out: true,
    media_json: JSON.stringify({ mime: 'audio/ogg', size: 4096, duration: 30, waveform: waveform(SILENT) }), text: '', reply_to: 0, edit_ts: 0, reactions: '' },
  // A note that carries no peaks at all: an old message, or a client that never
  // set the attribute. It must not draw a shape it does not have.
  { peer_key: 'chat:9', msg_id: 603, sender_key: 'user:3', ts: at(2), media_kind: 'voice', out: false,
    media_json: JSON.stringify({ mime: 'audio/ogg', size: 4096, duration: 30 }), text: '', reply_to: 0, edit_ts: 0, reactions: '' },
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
        self: { id: 1, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: GROUP,
          dialog: { peer_key: 'chat:9', pinned: false, unread: 0, top_message: 603, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: NOTES[2].ts },
          last: NOTES[2],
        }],
      });
    }
    if (p === '/api/messages') {
      return json(res, {
        messages: NOTES,
        peers: { 'chat:9': GROUP, 'user:3': HAMZA, 'user:1': SELF },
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

// The bars the card should draw, from the same bytes: one bar per slice, in the
// order the slices come, and nothing shorter than the floor that keeps a silence
// visible.
function expectedBars(base64) {
  const bytes = Buffer.from(base64, 'base64');
  return Array.from(bytes, (b) => Math.max(6, Math.min(100, Math.round((Math.min(31, b) / 31) * 100))));
}

const row = (id) => `#messages .msg[data-id="${id}"]`;
const sel = (id) => ({
  play: `${row(id)} .play.voice`,
  player: `${row(id)} .audio-player`,
  toggle: `${row(id)} .audio-toggle`,
  scrub: `${row(id)} .audio-scrub`,
  fill: `${row(id)} .audio-scrub-fill`,
  wave: `${row(id)} .audio-scrub .wave:not(.wave-played)`,
  played: `${row(id)} .audio-scrub .wave-played`,
  elapsed: `${row(id)} .audio-elapsed`,
  remaining: `${row(id)} .audio-remaining`,
  audio: `${row(id)} audio.player`,
  bubble: `${row(id)} .bubble`,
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
    args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  // Every window width the layout has a breakpoint for: the wide one, and the
  // one where the conversation is the whole window.
  for (const [width, lang] of [[1200, 'en'], [480, 'en'], [1200, 'ar'], [480, 'ar']]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const tag = `${lang}@${width}`;
    try {
      await page.setViewport({ width, height: 900 });
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      await page.goto(`http://127.0.0.1:${port}/#peer=chat:9`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      const rtl = lang === 'ar';

      // A rebuild of the conversation - the list is rewritten wholesale on every
      // refresh - used to take the player off the page with it and stop the sound.
      // The position lives in state now, so the player comes back where it was.
      const rebuilt = async (id) => {
        await page.evaluate(() => { renderMessages(true); });
        await page.waitForSelector(sel(id).player, { timeout: 10000 });
        await page.waitForFunction((s) => {
          const p = document.querySelector(s);
          return p && p.readyState >= 1;
        }, { timeout: 15000 }, sel(id).audio);
      };

      // Loading one note swaps the card for the player in place. The clip's own
      // length is read from the element, so every expectation below is the
      // audio's, not a number the harness happens to know.
      const load = async (id) => {
        await page.click(sel(id).play);
        await page.waitForSelector(sel(id).player, { timeout: 10000 });
        await page.waitForFunction((s) => {
          const p = document.querySelector(s);
          return p && Number.isFinite(p.duration) && Math.round(p.duration) === 30;
        }, { timeout: 15000 }, sel(id).audio);
        // Duration becomes known before canplay may finish the player's initial
        // autoplay. Wait for its exact settled UI before pausing, or a late
        // autoplay may turn the next trusted Play press into a Pause press.
        await page.waitForFunction(s => {
          const p = document.querySelector(s.audio), card = document.querySelector(s.player);
          const ready = p && p.readyState >= 3;
          const status = document.querySelector(s.bubble)?.textContent || '';
          return ready && (card?.dataset.state === 'playing' ||
            status.includes(t('Audio ready. Press Play in the player.')));
        }, { timeout: 15000 }, sel(id));
        await page.evaluate((s) => document.querySelector(s).pause(), sel(id).audio);
        await page.waitForFunction(s => {
          const p = document.querySelector(s.audio), card = document.querySelector(s.player);
          return p?.paused && card?.dataset.state === 'paused';
        }, { timeout: 5000 }, sel(id));
      };
      const state = (id) => page.evaluate((s) => {
        const scrub = document.querySelector(s.scrub);
        const player = document.querySelector(s.audio);
        const fill = document.querySelector(s.fill);
        const bar = document.querySelector(s.wave + ' i');
        return {
          role: scrub.getAttribute('role'),
          max: Number(scrub.getAttribute('aria-valuemax')),
          now: Number(scrub.getAttribute('aria-valuenow')),
          text: scrub.getAttribute('aria-valuetext'),
          label: scrub.getAttribute('aria-label'),
          duration: player.duration,
          current: player.currentTime,
          paused: player.paused,
          fill: fill.style.width,
          direction: getComputedStyle(scrub).direction,
          elapsed: document.querySelector(s.elapsed).textContent,
          remaining: document.querySelector(s.remaining).textContent,
          bars: document.querySelectorAll(s.wave + ' i').length,
          barHeight: bar ? bar.getBoundingClientRect().height : 0,
          waveHeight: document.querySelector(s.wave).getBoundingClientRect().height,
        };
      }, sel(id));
      const box = (selector) => page.evaluate((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }, selector);

      await load(601);
      const first = await state(601);

      // 1. The bars are the peaks that came with the message. Every bar is
      //    measured against the byte range it covers, so a drawing from the id,
      //    from the length, or from the end of the array all fail.
      const want = expectedBars(JSON.parse(NOTES[0].media_json).waveform);
      const drawn = await page.evaluate((s) => Array.from(document.querySelectorAll(s.wave + ' i'))
        .map((el) => el.getBoundingClientRect().height), sel(601));
      const tolerance = 1;
      const off = want.map((pct, i) => Math.abs((pct / 100) * first.waveHeight - drawn[i]));
      const worst = off.reduce((a, b) => Math.max(a, b), 0);
      check(`the bars are the peaks stored with the note (${tag})`,
        first.bars === want.length && worst <= tolerance,
        `${first.bars} bars, worst ${worst.toFixed(2)}px off; want ${want.slice(0, 6).join(',')}… got heights ${drawn.slice(0, 6).map((h) => h.toFixed(1)).join(',')}…`);

      // The shape is asymmetric, so a wave drawn from the wrong end of the
      // stored array, or from anything but these bytes, is not the same picture.
      const loudest = drawn.indexOf(Math.max(...drawn));
      const wantLoudest = want.indexOf(Math.max(...want));
      check(`the shape runs the way the note does (${tag})`, loudest === wantLoudest,
        `loudest bar ${loudest}, stored peak at ${wantLoudest} of ${drawn.length}`);

      // 2. The clocks. Elapsed and remaining, both readable, and they add up.
      await page.evaluate((s) => { const p = document.querySelector(s); p.currentTime = 12; }, sel(601).audio);
      await sleep(250);
      const at12 = await state(601);
      const secs = (text) => {
        const m = /(-?)(\d+):(\d\d)/.exec(text);
        return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : NaN;
      };
      check(`the clocks read elapsed and remaining (${tag})`,
        Math.abs(secs(at12.elapsed) - 12) <= 1 && Math.abs(secs(at12.remaining) + (30 - 12)) <= 1,
        `${at12.elapsed} / ${at12.remaining}`);
      check(`the clocks are laid out left to right inside an Arabic bubble (${tag})`,
        await page.evaluate((s) => getComputedStyle(document.querySelector(s.elapsed)).direction === 'ltr' &&
          getComputedStyle(document.querySelector(s.remaining)).direction === 'ltr', sel(601)),
        at12.elapsed);

      // 3. The playhead follows the sound. Playing, sampled four times: it has
      //    to advance with the audio, and it has to advance between samples
      //    rather than in one jump - four updates a second is what the old
      //    timeupdate-driven bar did, and it is what made it look like a step.
      await page.evaluate((s) => { const p = document.querySelector(s); p.currentTime = 0; }, sel(601).audio);
      await page.waitForFunction(s => {
        const p = document.querySelector(s.audio), card = document.querySelector(s.player);
        return p?.paused && card?.dataset.state === 'paused';
      }, { timeout: 5000 }, sel(601));
      await page.click(sel(601).toggle);
      await page.waitForFunction((s) => !document.querySelector(s).paused, { timeout: 5000 }, sel(601).audio);
      const samples = [];
      for (let i = 0; i < 4; i++) {
        await sleep(220);
        samples.push(await page.evaluate((s) => {
          const p = document.querySelector(s.audio);
          const f = document.querySelector(s.fill);
          return { at: p.currentTime, width: parseFloat(f.style.width) || 0 };
        }, sel(601)));
      }
      const monotonic = samples.every((s, i) => i === 0 || s.width > samples[i - 1].width);
      const agrees = samples.every((s) => Math.abs(s.width - (s.at / 30) * 100) < 2.5);
      check(`the playhead follows the sound (${tag})`, monotonic && agrees,
        samples.map((s) => `${s.at.toFixed(2)}s=${s.width.toFixed(1)}%`).join(' '));

      // 4. A drag moves it, and the sound does not fight the drag back. The
      //    audio keeps playing while the pointer is down; the marker stays where
      //    the pointer is, and nothing is written until it is released.
      const track = await box(sel(601).scrub);
      const before = await state(601);
      await page.mouse.move(track.x + track.w * 0.3, track.y + track.h / 2);
      await page.mouse.down();
      await page.mouse.move(track.x + track.w * 0.72, track.y + track.h / 2, { steps: 6 });
      await sleep(400);
      const held = await page.evaluate((s) => ({
        width: parseFloat(document.querySelector(s.fill).style.width) || 0,
        at: document.querySelector(s.audio).currentTime,
      }), sel(601));
      const heldFraction = rtl ? 1 - 0.72 : 0.72;
      check(`the marker stays where the drag put it, with the sound still playing (${tag})`,
        Math.abs(held.width - heldFraction * 100) < 2 && Math.abs(held.at - before.current) < 3,
        `marker ${held.width.toFixed(1)}% (want ${(heldFraction * 100).toFixed(0)}%), audio ${before.current.toFixed(2)}s -> ${held.at.toFixed(2)}s`);
      await page.mouse.up();
      await sleep(300);
      const dropped = await state(601);
      check(`releasing the drag seeks to it (${tag})`,
        Math.abs(dropped.current - heldFraction * 30) < 1.2,
        `current=${dropped.current.toFixed(2)} want≈${(heldFraction * 30).toFixed(2)}`);
      await page.evaluate((s) => document.querySelector(s).pause(), sel(601).audio);
      await sleep(150);

      // The rebuild case: play, move the playhead, rewrite the list, and the player
      // must still be there at the same position - which is what fails without the
      // state that carries it across the write.
      // The note may already be a player by this point; only press Play if the
      // card is still the card. The setup is wrapped so a missing player reports
      // as this check failing rather than aborting the rest of the tag.
      let carried = { present: false, time: -1 };
      try {
        if (await page.$(sel(601).play)) await load(601);
        await page.waitForSelector(sel(601).player, { timeout: 10000 });
        await page.evaluate((s) => { document.querySelector(s).currentTime = 8; }, sel(601).audio);
        await page.waitForFunction((s) => Math.abs(document.querySelector(s).currentTime - 8) < 1, {}, sel(601).audio);
        await rebuilt(601);
        carried = await page.evaluate((s) => {
          const player = document.querySelector(s.audio);
          return { present: Boolean(document.querySelector(s.player)), time: player ? player.currentTime : -1 };
        }, sel(601));
      } catch (e) {
        carried = { present: false, time: -1, why: String((e && e.message) || e).split('\n')[0] };
      }
      check(`the player survives a conversation rebuild (${tag})`, carried.present, JSON.stringify(carried));
      check(`and the position it had reached survives with it (${tag})`,
        Math.abs(carried.time - 8) < 1.5, JSON.stringify(carried));


      // 5. A click jumps, and does not start the sound.
      const clicked = await page.evaluate((s) => {
        const el = document.querySelector(s);
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width * 0.4, y: r.top + r.height / 2 };
      }, sel(601).scrub);
      await page.mouse.click(clicked.x, clicked.y);
      await sleep(300);
      const afterClick = await state(601);
      check(`a click jumps to that position (${tag})`,
        Math.abs(afterClick.current - (rtl ? 0.6 : 0.4) * 30) < 1.2 && afterClick.paused,
        `current=${afterClick.current.toFixed(2)} paused=${afterClick.paused}`);

      // 6. The playhead is the accent, on the edge the progress grows towards.
      const edge = await page.evaluate((s) => {
        const fill = document.querySelector(s.fill);
        const scrub = document.querySelector(s.scrub);
        const f = fill.getBoundingClientRect(), t = scrub.getBoundingClientRect();
        const cs = getComputedStyle(fill);
        return { fillLeft: f.left, fillRight: f.right, trackLeft: t.left, trackRight: t.right, trackWidth: t.width,
          borderLeft: cs.borderLeftWidth, borderRight: cs.borderRightWidth };
      }, sel(601));
      const fraction = afterClick.current / afterClick.duration;
      const progressX = rtl ? edge.trackRight - edge.trackWidth * fraction : edge.trackLeft + edge.trackWidth * fraction;
      check(`the playhead sits on the progress edge (${tag})`,
        rtl ? Math.abs(edge.fillLeft - progressX) < 4 && edge.borderLeft === '2px' && edge.borderRight === '0px'
          : Math.abs(edge.fillRight - progressX) < 4 && edge.borderRight === '2px' && edge.borderLeft === '0px',
        JSON.stringify(edge));

      // 7. The played part is a different colour from the rest of the wave, and
      //    on his own bubble it is the bubble's own text rather than an accent
      //    that would be the bubble.
      const colours = await page.evaluate((s) => {
        const dim = getComputedStyle(document.querySelector(s.wave + ' i')).backgroundColor;
        const lit = getComputedStyle(document.querySelector(s.played + ' i')).backgroundColor;
        const accent = getComputedStyle(document.querySelector(s.scrub)).getPropertyValue('--accent').trim();
        return { dim, lit, accent };
      }, sel(601));
      check(`the played part is drawn differently from the rest (${tag})`, colours.dim !== colours.lit,
        JSON.stringify(colours));

      // 8. The note that carries no peaks draws no bars, and still seeks: a
      //    decorative shape is exactly what this replaces.
      await load(603);
      const bare = await page.evaluate((s) => ({
        bars: document.querySelectorAll(s.wave + ' i').length,
        empty: document.querySelector(s.wave).classList.contains('is-empty'),
        scrubHeight: document.querySelector(s.scrub).getBoundingClientRect().height,
      }), sel(603));
      check(`a note with no stored peaks draws no bars (${tag})`, bare.bars === 0 && bare.empty,
        JSON.stringify(bare));
      const bareBox = await box(sel(603).scrub);
      await page.mouse.click(bareBox.x + bareBox.w * 0.5, bareBox.y + bareBox.h / 2);
      await sleep(250);
      const bareAfter = await state(603);
      check(`a note with no stored peaks still seeks (${tag})`,
        bareAfter.current > 0 && bareAfter.current < 30, `current=${bareAfter.current.toFixed(2)}`);

      // 9. His own bubble, stored silent: the same component, and a flat wave.
      await load(602);
      const own = await page.evaluate((s) => {
        const bars = Array.from(document.querySelectorAll(s.wave + ' i')).map((el) => el.getBoundingClientRect().height);
        const out = document.querySelector(s.bubble).closest('.msg').classList.contains('out');
        return {
          out,
          bars: bars.length,
          flat: bars.length > 0 && bars.every((h) => Math.abs(h - bars[0]) < 0.6),
          lit: getComputedStyle(document.querySelector(s.played + ' i')).backgroundColor,
          text: getComputedStyle(document.querySelector(s.bubble)).color,
          toggle: !!document.querySelector(s.toggle),
          times: !!document.querySelector(s.elapsed),
        };
      }, sel(602));
      check(`a silence stored as zeroes reads flat (${tag})`, own.flat, JSON.stringify(own));
      check(`his own bubble draws the same component (${tag})`,
        own.out && own.toggle && own.times && own.bars > 0, JSON.stringify(own));

      // 10. The card is the same height and the same tap target in both
      //     languages, and nothing overflows at either width. Measured, not
      //     described: the two clocks are the only text whose width can move.
      const geometry = await page.evaluate((ids) => {
        const out = {};
        for (const id of ids) {
          const row = document.querySelector(`#messages .msg[data-id="${id}"]`);
          const card = row.querySelector('.audio-player');
          const toggle = row.querySelector('.audio-toggle');
          const bubble = row.querySelector('.bubble');
          const times = row.querySelector('.audio-times');
          const c = card.getBoundingClientRect(), t = toggle.getBoundingClientRect();
          out[id] = {
            card: { w: Math.round(c.width), h: Math.round(c.height) },
            toggle: { w: Math.round(t.width), h: Math.round(t.height) },
            overflow: bubble.scrollWidth - bubble.clientWidth,
            timesOverflow: times.scrollWidth - times.clientWidth,
            timesHeight: Math.round(times.getBoundingClientRect().height),
            bubbleWidth: Math.round(bubble.getBoundingClientRect().width),
            window: window.innerWidth,
          };
        }
        return out;
      }, [601, 602, 603]);
      const g = geometry[601];
      check(`nothing overflows the bubble at ${width}px (${tag})`,
        geometry[601].overflow <= 1 && geometry[601].timesOverflow <= 1 &&
        geometry[602].overflow <= 1 && geometry[603].overflow <= 1,
        JSON.stringify(Object.fromEntries(Object.entries(geometry).map(([k, v]) => [k, v.overflow]))));
      check(`the control is a real tap target (${tag})`, g.toggle.w >= 38 && g.toggle.h >= 38,
        JSON.stringify(g.toggle));
      // Reported for the comparison across languages below.
      results.push({ measure: true, lang, width, geometry });
      check(`no uncaught page errors (${tag})`, errors.length === 0, errors.slice(0, 2).join(' | '));
    } catch (err) {
      check(`the harness reached its own end (${tag})`, false, String(err && err.message || err));
    } finally {
      await context.close();
    }
  }
  await browser.close();
  server.close();

  // The same card in both languages and at both widths: a height or a tap
  // target that moves between them is a layout that was never checked in the
  // language it is not written in.
  const measured = results.filter((r) => r.measure);
  for (const width of [1200, 480]) {
    const pair = measured.filter((m) => m.width === width);
    const en = pair.find((m) => m.lang === 'en'), ar = pair.find((m) => m.lang === 'ar');
    if (!en || !ar) continue;
    for (const id of ['601', '602', '603']) {
      const a = en.geometry[id], b = ar.geometry[id];
      const same = a.card.h === b.card.h && a.card.w === b.card.w &&
        a.toggle.w === b.toggle.w && a.toggle.h === b.toggle.h && a.timesHeight === b.timesHeight;
      check(`the card measures the same in Arabic and English at ${width}px (note ${id})`, same,
        `en ${JSON.stringify(a)} ar ${JSON.stringify(b)}`);
    }
  }

  let bad = 0;
  for (const r of results) {
    if (r.measure) continue;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
