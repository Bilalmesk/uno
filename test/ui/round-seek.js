// Seeking inside a round video message. The clip is watched in the
// conversation, so it carries its own strip over the bottom edge of the
// picture instead of the browser control bar: press and drag to move the
// marker, release to commit, click the picture to play or pause.
//
// What it must not do is as much of the point as what it must: moving over the
// strip fetches nothing, a drag previews without moving the clip until it is
// released, a click on the strip is not a play/pause, and none of this reaches
// an ordinary video message, which keeps the browser's own controls.
//
// The fixture is a group chat with a round video and a plain video, plus a
// second chat to switch to, because the position has to survive the row being
// rebuilt rather than only the player being reused.
//
//   node test/ui/round-seek.js
//
// Self-contained: it serves web/static and the clip itself, so no stub and no
// fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const CLIP = fs.readFileSync(path.join(__dirname, 'clip.mp4'));
// The clip's bytes can be held, so the harness can look at the surface while
// the file is on its way rather than after it has arrived.
let holdClip = false;
let badClip = false;
const heldClips = [];
let playCount = 0;
const releaseClips = () => {
  const held = heldClips.splice(0);
  for (const res of held) {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': CLIP.length, 'Cache-Control': 'no-store' });
    res.end(CLIP);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GROUP = { key: 'chat:9', kind: 'group', id: 9, access_hash: 0, title: 'Team Chat', photo_id: 0, photo_dc: 0, members: 3, updated_at: 0 };
const HAMZA = { key: 'user:3', kind: 'user', id: 3, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const OTHER = { key: 'user:5', kind: 'user', id: 5, access_hash: 0, title: 'Nadia Alaoui', username: 'nadia_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };

const BASE = Date.UTC(2026, 11, 18, 9, 14);
const ROUND_JSON = JSON.stringify({ mime: 'video/mp4', size: CLIP.length, w: 240, h: 240, duration: 2 });
const VIDEO_JSON = JSON.stringify({ mime: 'video/mp4', size: CLIP.length, w: 320, h: 200, duration: 2, name: 'clip.mp4' });
const MESSAGES = {
  'chat:9': [
    { peer_key: 'chat:9', msg_id: 601, sender_key: 'user:3', ts: Math.floor(BASE / 1000), media_kind: 'round', media_json: ROUND_JSON, text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
    { peer_key: 'chat:9', msg_id: 602, sender_key: 'user:3', ts: Math.floor(BASE / 1000) + 60, media_kind: 'video', media_json: VIDEO_JSON, text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  ],
  'user:5': [
    { peer_key: 'user:5', msg_id: 701, sender_key: 'user:5', ts: Math.floor(BASE / 1000) + 120, media_kind: '', media_json: '', text: 'another chat', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  ],
};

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
        dialogs: [
          { peer: GROUP, dialog: { peer_key: 'chat:9', pinned: false, unread: 0, top_message: 602, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES['chat:9'][1].ts }, last: MESSAGES['chat:9'][1] },
          { peer: OTHER, dialog: { peer_key: 'user:5', pinned: false, unread: 0, top_message: 701, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES['user:5'][0].ts }, last: MESSAGES['user:5'][0] },
        ],
      });
    }
    if (p === '/api/messages') {
      const peer = url.searchParams.get('peer') || 'chat:9';
      return json(res, {
        messages: MESSAGES[peer] || [],
        peers: { 'chat:9': GROUP, 'user:5': OTHER, 'user:3': HAMZA },
        read_outbox: 0, read_inbox: 0,
      });
    }
    if (p === '/api/play') {
      // A fresh address each time, so the browser cannot answer from its cache
      // and hide the very wait this harness holds the bytes to measure.
      playCount += 1;
      return json(res, { url: `http://127.0.0.1:${res.req.socket.localPort}/clip.mp4?n=${playCount}`, mime: 'video/mp4', size: CLIP.length });
    }
    if (p === '/clip.mp4') {
      if (badClip) {
        // A URL that answers with bytes that are not a video: the player's own
        // decode failure, not a network one.
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 12, 'Cache-Control': 'no-store' });
        return res.end('not-a-video!');
      }
      if (holdClip) { heldClips.push(res); return; }
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': CLIP.length, 'Cache-Control': 'no-store' });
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
  play: `${row(id)} .play.video`,
  strip: `${row(id)} .round-seek`,
  player: `${row(id)} video.player`,
  fill: `${row(id)} .round-seek-fill`,
  thumb: `${row(id)} .round-seek-thumb`,
  clock: `${row(id)} .round-seek-time`,
  toggle: `${row(id)} .video-playback-toggle`,
  mute: `${row(id)} .round-mute`,
  surface: `${row(id)} .video-surface`,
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
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      const plays = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('request', (req) => { if (/\/api\/play|clip\.mp4/.test(req.url())) plays.push(req.url()); });
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      await page.goto(`http://127.0.0.1:${port}/#peer=chat:9`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(sel(601).play, { timeout: 20000 });
      const rtl = lang === 'ar';

      const open = async (id) => {
        await page.click(sel(id).play);
        await page.waitForSelector(sel(id).player, { timeout: 15000 });
        await page.waitForFunction((s) => {
          const p = document.querySelector(s);
          return p && Number.isFinite(p.duration) && p.duration > 1.5;
        }, { timeout: 20000 }, sel(id).player);
        await sleep(250);
      };
      const state = (id) => page.evaluate((s) => {
        const strip = document.querySelector(s.strip);
        const player = document.querySelector(s.player);
        const clock = document.querySelector(s.clock);
        return {
          exists: !!strip,
          role: strip ? strip.getAttribute('role') : '',
          label: strip ? strip.getAttribute('aria-label') : '',
          min: strip ? strip.getAttribute('aria-valuemin') : '',
          max: strip ? Number(strip.getAttribute('aria-valuemax')) : 0,
          now: strip ? Number(strip.getAttribute('aria-valuenow')) : 0,
          text: strip ? strip.getAttribute('aria-valuetext') : '',
          clockText: clock ? clock.textContent : '',
          clockOpacity: clock ? getComputedStyle(clock).opacity : '',
          dragging: strip ? strip.classList.contains('is-dragging') : false,
          controls: player ? player.controls : null,
          duration: player ? player.duration : 0,
          current: player ? player.currentTime : 0,
          paused: player ? player.paused : true,
        };
      }, sel(id));
      const box = (s) => page.evaluate((q) => {
        const r = document.querySelector(q).getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, top: r.top };
      }, s);

      const switchTo = async (peer) => {
        await page.click(`#chatlist .row[data-peer="${peer}"]`);
        await sleep(500);
      };

      const closed = await state(601);
      check('a round video shows no strip before it is opened', !closed.exists, `exists=${closed.exists}`);

      await open(601);
      const opened = await state(601);

      check('the round video plays without the browser control bar', opened.controls === false, `controls=${opened.controls}`);
      // An ordinary video is watched in the player window now, not in its row:
      // the row keeps no video element, and the window brings its own transport
      // instead of the browser's control bar, so neither surface gets a strip.
      await page.click(sel(602).play);
      await page.waitForSelector('#player[open]', { timeout: 15000 });
      await page.waitForFunction(() => {
        const v = document.querySelector('#player-video');
        return v && Number.isFinite(v.duration) && v.duration > 1.5;
      }, { timeout: 20000 });
      const plain = await page.evaluate((s) => ({
        rowVideo: !!document.querySelector(s.player),
        rowStrip: !!document.querySelector(s.strip),
        controls: document.querySelector('#player-video').controls,
        duration: document.querySelector('#player-video').duration,
        transport: !!document.querySelector('#player-seek'),
      }), sel(602));
      check('an ordinary video opens in the player window', plain.duration > 1.5, `duration=${plain.duration}`);
      check('an ordinary video leaves no video element in its row', !plain.rowVideo, `rowVideo=${plain.rowVideo}`);
      check('the player brings its own transport, not the browser control bar',
        plain.controls === false && plain.transport, JSON.stringify(plain));
      check('an ordinary video gets no strip of its own', !plain.rowStrip, `rowStrip=${plain.rowStrip}`);
      await page.click('#player-close');
      await page.waitForFunction(() => !document.querySelector('#player').open, { timeout: 10000 });
      await sleep(200);

      check('the strip is a slider', opened.role === 'slider' && opened.min === '0', JSON.stringify({ role: opened.role, min: opened.min }));
      check('the strip takes its length from the clip', Math.round(opened.max) === Math.round(opened.duration), `max=${opened.max} duration=${opened.duration}`);
      check('the strip is named', !!opened.label, opened.label);
      check('the strip says where it is in words', /\d+:\d\d \/ \d+:\d\d/.test(opened.text), opened.text);

      const stripBox = await box(sel(601).strip);
      const playerBox = await box(sel(601).player);
      const surfaceBox = await box(sel(601).surface);
      check('the strip sits inside the picture, along its bottom edge',
        stripBox.top > playerBox.top + playerBox.h * 0.6 && stripBox.bottom <= playerBox.bottom + 1 &&
        stripBox.top >= playerBox.top && stripBox.w > playerBox.w * 0.6,
        JSON.stringify({ strip: stripBox, player: playerBox, surface: surfaceBox }));

      check('the clock is hidden while nothing is being dragged', Number(opened.clockOpacity) === 0, `opacity=${opened.clockOpacity}`);

      // The play/pause control is there for the keyboard, not for the eye: a
      // round video at rest must look like Telegram, not like a debug panel.
      const rest = await page.evaluate((s) => {
        const t = document.querySelector(s.toggle);
        const r = t.getBoundingClientRect();
        return { w: r.width, h: r.height, text: t.textContent, name: t.getAttribute('aria-label'), hidden: t.hidden };
      }, sel(601));
      check('the play button is out of the way while nothing needs it',
        !rest.hidden && rest.w <= 2 && rest.h <= 2 && !!rest.text, JSON.stringify(rest));
      await page.focus(sel(601).strip);
      await page.keyboard.press('Tab');
      await sleep(150);
      const focused = await page.evaluate((s) => {
        const t = document.querySelector(s.toggle);
        const r = t.getBoundingClientRect();
        const cs = getComputedStyle(t);
        return { focused: document.activeElement === t, visible: t.matches(':focus-visible'), w: r.width, h: r.height, radius: cs.borderRadius, text: t.textContent };
      }, sel(601));
      check('tabbing to the play button brings it back as a pill',
        focused.focused && focused.w > 40 && focused.h >= 24 && parseFloat(focused.radius) >= 20,
        JSON.stringify(focused));

      // The clock has to stay readable over whatever the clip shows, so its
      // background is opaque and the two colours are measured against it.
      const contrast = await page.evaluate((s) => {
        const el = document.querySelector(s.clock);
        const cs = getComputedStyle(el);
        const parse = (value) => (value.match(/[\d.]+/g) || []).map(Number);
        const [r, g, b, a = 1] = parse(cs.backgroundColor);
        const [tr, tg, tb] = parse(cs.color);
        const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        const l = (R, G, B) => 0.2126 * lin(R) + 0.7152 * lin(G) + 0.0722 * lin(B);
        const one = l(r, g, b), two = l(tr, tg, tb);
        const ratio = (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
        return { alpha: a, ratio: Math.round(ratio * 10) / 10, background: cs.backgroundColor, color: cs.color };
      }, sel(601));
      check('the clock stays readable over any clip: opaque background, contrast at least 4.5',
        contrast.alpha === 1 && contrast.ratio >= 4.5, JSON.stringify(contrast));

      await page.evaluate((s) => document.querySelector(s).pause(), sel(601).player);
      await sleep(200);
      const before = await state(601);
      const requestsBefore = plays.length;
      await page.mouse.move(stripBox.x + stripBox.w * 0.2, stripBox.y + stripBox.h / 2);
      await page.mouse.move(stripBox.x + stripBox.w * 0.8, stripBox.y + stripBox.h / 2);
      await sleep(250);
      const hovered = await state(601);
      check('moving over the strip plays nothing, fetches nothing and moves nothing',
        Math.abs(hovered.current - before.current) < 0.05 && hovered.paused && plays.length === requestsBefore && hovered.now === before.now,
        `current ${before.current.toFixed(2)} -> ${hovered.current.toFixed(2)}, paused=${hovered.paused}, requests ${requestsBefore} -> ${plays.length}`);

      // Measured again here: opening the second video reflowed the list, and a
      // stale box would put the press on the picture instead of the strip.
      // Scrolled into the middle and measured again: opening the second video
      // reflows the list, and a stale or off-screen box puts the press on
      // whatever happens to be under it instead of the strip.
      await page.evaluate((q) => document.querySelector(q).scrollIntoView({ block: 'center' }), sel(601).strip);
      await sleep(150);
      Object.assign(stripBox, await box(sel(601).strip));
      const under = await page.evaluate(({ q, x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return { hit: hit ? hit.className : '', inside: !!hit && !!hit.closest(q) };
      }, { q: sel(601).strip, x: stripBox.x + stripBox.w * 0.7, y: stripBox.y + stripBox.h / 2 });
      check('the press lands on the strip and nothing else', under.inside, JSON.stringify(under));
      // Press at seven tenths across and drag to three: a left-to-right window
      // reads that as the third of the clip, a right-to-left one as the seventh.
      const fraction = rtl ? 0.7 : 0.3;
      await page.mouse.move(stripBox.x + stripBox.w * 0.7, stripBox.y + stripBox.h / 2);
      await page.mouse.down();
      await page.mouse.move(stripBox.x + stripBox.w * 0.5, stripBox.y + stripBox.h / 2, { steps: 4 });
      await page.mouse.move(stripBox.x + stripBox.w * 0.3, stripBox.y + stripBox.h / 2, { steps: 4 });
      await sleep(200);
      const dragging = await state(601);
      check('a drag previews the position without moving the clip',
        Math.abs(dragging.current - before.current) < 0.05 && dragging.now === Math.round(dragging.duration * fraction),
        `current=${dragging.current.toFixed(2)} now=${dragging.now} expected≈${(dragging.duration * fraction).toFixed(2)}`);
      const cover = await page.evaluate((s) => {
        const clock = document.querySelector(s.clock);
        const toggle = document.querySelector(`${s.surface} .video-playback-toggle`);
        const c = clock.getBoundingClientRect();
        const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
        const t = toggle ? toggle.getBoundingClientRect() : null;
        const overlap = t && !(t.right <= c.left || t.left >= c.right || t.bottom <= c.top || t.top >= c.bottom);
        return { covered: hit !== clock, hit: hit ? hit.className : '', overlap: !!overlap };
      }, sel(601));
      check('the clock is not covered by the player button or anything else',
        !cover.covered && !cover.overlap, JSON.stringify(cover));
      check('the clock shows both times while dragging',
        dragging.dragging && Number(dragging.clockOpacity) === 1 && /\d+:\d\d \/ \d+:\d\d/.test(dragging.clockText),
        `${dragging.clockText} opacity=${dragging.clockOpacity}`);

      await page.mouse.up();
      await sleep(300);
      const released = await state(601);
      check('releasing the drag moves the clip to that position',
        Math.abs(released.current - released.duration * fraction) < 0.35 && released.paused,
        `current=${released.current.toFixed(2)} expected≈${(released.duration * fraction).toFixed(2)}`);
      check('the clock goes away again after the drag',
        !released.dragging && Number(released.clockOpacity) === 0, `opacity=${released.clockOpacity}`);
      check('the marker and the clip agree after the release',
        Math.abs(released.now - Math.round(released.current)) <= 1, `now=${released.now} current=${released.current.toFixed(2)}`);

      await page.mouse.click(stripBox.x + stripBox.w * 0.5, stripBox.y + stripBox.h / 2);
      await sleep(250);
      const clickedStrip = await state(601);
      check('a click on the strip seeks and does not start playback', clickedStrip.paused,
        `paused=${clickedStrip.paused}`);

      await page.focus(sel(601).strip);
      await page.keyboard.press('End');
      await sleep(250);
      const end = await state(601);
      check('End takes the clip to its end', Math.abs(end.current - end.duration) < 0.3, `current=${end.current.toFixed(2)} duration=${end.duration}`);
      await page.keyboard.press('Home');
      await sleep(250);
      const home = await state(601);
      check('Home takes the clip back to the start', home.current < 0.2, `current=${home.current.toFixed(2)}`);
      const forwardKey = rtl ? 'ArrowLeft' : 'ArrowRight';
      await page.keyboard.press(forwardKey);
      await sleep(250);
      const stepped = await state(601);
      check('an arrow key moves the clip and leaves it paused',
        stepped.current > home.current + 0.2 && stepped.paused, `current=${stepped.current.toFixed(2)} paused=${stepped.paused}`);

      // Park the clip in the middle, so a restart from the end cannot be
      // mistaken for a jump.
      await page.mouse.click(stripBox.x + stripBox.w * 0.5, stripBox.y + stripBox.h / 2);
      await sleep(250);
      const seeked = await state(601);
      await page.click(sel(601).player);
      await sleep(400);
      const playing = await state(601);
      check('clicking the picture starts playback', !playing.paused, `paused=${playing.paused}`);
      check('clicking the picture does not jump the clip',
        Math.abs(playing.current - seeked.current) < 0.6, `${seeked.current.toFixed(2)} -> ${playing.current.toFixed(2)}`);
      await page.click(sel(601).player);
      await sleep(300);
      const pausedAgain = await state(601);
      check('clicking the picture again pauses it', pausedAgain.paused, `paused=${pausedAgain.paused}`);

      // The clip carries sound, so it carries a way to silence it: top centre,
      // the action in the name, the state on the button and kept per message.
      const mute = (id) => page.evaluate((s) => {
        const b = document.querySelector(s.mute);
        const player = document.querySelector(s.player);
        if (!b) return { exists: false };
        const r = b.getBoundingClientRect();
        const p = player.getBoundingClientRect();
        return {
          exists: true, pressed: b.getAttribute('aria-pressed'), name: b.getAttribute('aria-label'),
          muted: player.muted, paused: player.paused, icon: b.innerHTML,
          centre: Math.round(r.left + r.width / 2), pictureCentre: Math.round(p.left + p.width / 2),
          top: Math.round(r.top - p.top),
        };
      }, sel(id));
      const initialMute = await mute(601);
      check('a round video has a mute control', initialMute.exists, JSON.stringify(initialMute));
      check('it starts unmuted and says the press will mute',
        initialMute.muted === false && initialMute.pressed === 'false' && initialMute.name === (rtl ? '\u0643\u062a\u0645 \u0627\u0644\u0635\u0648\u062a' : 'Mute'),
        JSON.stringify({ muted: initialMute.muted, pressed: initialMute.pressed, name: initialMute.name }));
      check('the mute sits at the top centre of the picture',
        Math.abs(initialMute.centre - initialMute.pictureCentre) <= 2 && initialMute.top >= 0 && initialMute.top <= 40,
        JSON.stringify({ centre: initialMute.centre, pictureCentre: initialMute.pictureCentre, top: initialMute.top }));
      const plainMute = await mute(602);
      check('an ordinary video has no mute control of its own', !plainMute.exists, JSON.stringify(plainMute));

      await page.click(sel(601).mute);
      await sleep(250);
      const mutedState = await mute(601);
      check('one press silences the clip and the name now says unmute',
        mutedState.muted === true && mutedState.pressed === 'true' && mutedState.name === (rtl ? '\u0625\u0644\u063a\u0627\u0621 \u0643\u062a\u0645 \u0627\u0644\u0635\u0648\u062a' : 'Unmute'),
        JSON.stringify({ muted: mutedState.muted, pressed: mutedState.pressed, name: mutedState.name }));
      check('the press does not start or stop the clip', mutedState.paused, `paused=${mutedState.paused}`);
      check('the button shows its state, not only its name', mutedState.icon !== initialMute.icon, `icon length ${mutedState.icon.length}`);

      // Kept per message: the row is rebuilt, the clip comes back silent.
      await switchTo('user:5');
      await page.waitForSelector(row(701), { timeout: 15000 });
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      await open(601);
      await page.evaluate((s) => document.querySelector(s).pause(), sel(601).player);
      await sleep(200);
      const afterRebuild = await mute(601);
      check('the silence survives a rebuilt row and a replay',
        afterRebuild.muted === true && afterRebuild.pressed === 'true',
        JSON.stringify({ muted: afterRebuild.muted, pressed: afterRebuild.pressed }));
      await page.click(sel(601).mute);
      await sleep(250);
      const unmuted = await mute(601);
      check('a second press brings the sound back and the name follows',
        unmuted.muted === false && unmuted.pressed === 'false' && unmuted.name === (rtl ? '\u0643\u062a\u0645 \u0627\u0644\u0635\u0648\u062a' : 'Mute'),
        JSON.stringify({ muted: unmuted.muted, name: unmuted.name }));

      // The two-second fixture can already be in the final 400ms, where
      // resume is intentionally cleared. Leave it at a known midpoint.
      await page.$eval(sel(601).player, p => p.pause());
      await page.click(sel(601).strip);
      await page.waitForFunction(s => !document.querySelector(s).seeking, {}, sel(601).player);
      // Sample before autoplay can advance the fixture. The app restores
      // its saved position on loadedmetadata, before the first canplay.
      const replayStart = async id => {
        await page.evaluate(s => {
          function sample(event) {
            if (!event.target.matches(s)) return;
            document.removeEventListener('canplay', sample, true);
            event.target.dataset.startTime = String(event.target.currentTime);
          }
          document.addEventListener('canplay', sample, true);
        }, sel(id).player);
        await open(id);
        await page.waitForSelector(sel(id).player + '[data-start-time]');
        return page.$eval(sel(id).player, p => {
          p.pause();
          return Number(p.dataset.startTime);
        });
      };
      const left = await state(601);
      await switchTo('user:5');
      await page.waitForSelector(row(701), { timeout: 15000 });
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      const rebuilt = await state(601);
      check('the row really was rebuilt before the replay', !rebuilt.exists, `exists=${rebuilt.exists}`);
      const replayed = await replayStart(601);
      check('a replay resumes where the clip was left',
        Math.abs(replayed - left.current) < 0.5 && left.current > 0.3,
        `left ${left.current.toFixed(2)} -> replay ${replayed.toFixed(2)}`);

      await page.evaluate((s) => {
        const p = document.querySelector(s);
        p.currentTime = Math.max(0, p.duration - 0.15);
        p.play().catch(() => {});
      }, sel(601).player);
      await page.waitForFunction((s) => document.querySelector(s)?.ended === true, { timeout: 10000 }, sel(601).player);
      await sleep(200);
      await switchTo('user:5');
      await page.waitForSelector(row(701), { timeout: 15000 });
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      const afterEnd = await replayStart(601);
      check('a clip that finished starts over on the next play', afterEnd < 0.4, `current=${afterEnd.toFixed(2)}`);

      // Waiting is a shape, not a sentence: while the bytes are still coming
      // the surface says it is working, and the ring and the stop stay on it
      // even after a round video has swapped its badge for its player.
      await switchTo('user:5');
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      holdClip = true;
      await page.click(sel(601).play);
      await sleep(400);
      const waiting = await page.evaluate((s) => {
        const surface = document.querySelector(s);
        const cancel = surface && surface.querySelector('.video-wait-cancel');
        const ring = getComputedStyle(surface, '::after');
        return {
          preparing: surface.classList.contains('is-preparing'),
          busy: surface.getAttribute('aria-busy'),
          ring: ring.content !== 'none' && ring.content !== '',
          cancel: !!cancel && !cancel.hidden,
        };
      }, sel(601).surface);
      check('a round video says it is working while its bytes are still coming',
        waiting.preparing && waiting.busy === 'true' && waiting.ring && waiting.cancel,
        JSON.stringify(waiting));
      holdClip = false;
      releaseClips();
      await page.waitForFunction((s) => {
        const p = document.querySelector(s);
        return p && p.readyState >= 3;
      }, { timeout: 20000 }, sel(601).player);
      await sleep(250);
      const settled = await page.evaluate((s) => {
        const surface = document.querySelector(s);
        return { preparing: surface.classList.contains('is-preparing'), busy: surface.getAttribute('aria-busy') };
      }, sel(601).surface);
      check('and the wait ends when the file can play', !settled.preparing && settled.busy === null, JSON.stringify(settled));

      // Stopping the wait after the player is on screen puts the badge back and
      // drops the file: the picture must not arrive after the person stopped it.
      await switchTo('user:5');
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      holdClip = true;
      await page.click(sel(601).play);
      await sleep(400);
      const beforeStop = await page.evaluate(() => {
        const cancel = document.querySelector('#messages .msg[data-id="601"] .video-wait-cancel');
        return { exists: Boolean(cancel), hidden: cancel ? cancel.hidden : null,
          text: cancel ? cancel.textContent.trim() : '' };
      });
      check('the stop is on screen while the bytes are held', beforeStop.exists && !beforeStop.hidden, JSON.stringify(beforeStop));
      await page.evaluate(() => document.querySelector('#messages .msg[data-id="601"] .video-wait-cancel').click());
      await sleep(300);
      const stopped = await page.evaluate((s) => ({
        player: Boolean(document.querySelector(s)),
        badge: Boolean(document.querySelector(`${'#messages .msg[data-id="601"]'} .play.video`)),
        preparing: document.querySelector('#messages .msg[data-id="601"] .video-surface').classList.contains('is-preparing'),
      }), sel(601).player);
      check('stopping the wait puts the badge back and drops the file',
        stopped.player === false && stopped.badge === true && stopped.preparing === false,
        JSON.stringify(stopped));
      holdClip = false;
      releaseClips();
      await sleep(500);
      const afterStop = await page.evaluate((s) => Boolean(document.querySelector(s)), sel(601).player);
      check('and the bytes that arrive afterwards decode nothing', afterStop === false, `player=${afterStop}`);

      // A stopped wait retires the controls it built, so the next attempt makes
      // one set rather than a second one beside the dead one.
      await switchTo('user:5');
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      holdClip = true;
      await page.click(sel(601).play);
      await sleep(300);
      await page.evaluate(() => document.querySelector('#messages .msg[data-id="601"] .video-wait-cancel').click());
      await sleep(200);
      holdClip = false;
      releaseClips();
      await sleep(300);
      await page.click(sel(601).play);
      await page.waitForFunction((s) => {
        const p = document.querySelector(s);
        return p && p.readyState >= 3;
      }, { timeout: 20000 }, sel(601).player);
      await sleep(300);
      const controls = await page.evaluate(() => {
        const row = '#messages .msg[data-id="601"]';
        return {
          frames: document.querySelectorAll(row + ' .round-frame').length,
          strips: document.querySelectorAll(row + ' .round-seek').length,
          mutes: document.querySelectorAll(row + ' .round-mute').length,
          toggles: document.querySelectorAll(row + ' .video-playback-toggle').length,
          players: document.querySelectorAll(row + ' video.player').length,
        };
      });
      check('a stopped wait leaves nothing behind and a retry builds one set',
        controls.frames === 1 && controls.strips === 1 && controls.mutes === 1 &&
        controls.toggles === 1 && controls.players === 1, JSON.stringify(controls));

      // A file that cannot be decoded says so and takes its wait with it.
      await switchTo('user:5');
      await switchTo('chat:9');
      await page.waitForSelector(sel(601).play, { timeout: 15000 });
      badClip = true;
      await page.click(sel(601).play);
      // Polled rather than awaited: a wait that never retires should be reported
      // as the finding it is, not as a timeout that hides the state.
      let retired = false;
      for (let i = 0; i < 60 && !retired; i += 1) {
        retired = await page.evaluate(() => {
          const row = document.querySelector('#messages .msg[data-id="601"]');
          return Boolean(row) && !row.querySelector('.video-surface').classList.contains('is-preparing');
        });
        if (!retired) await sleep(250);
      }
      await sleep(200);
      const broken = await page.evaluate(() => {
        const row = document.querySelector('#messages .msg[data-id="601"]');
        const surface = row.querySelector('.video-surface');
        return {
          preparing: surface.classList.contains('is-preparing'),
          busy: surface.getAttribute('aria-busy'),
          stop: !row.querySelector('.video-wait-cancel').hidden,
          frames: row.querySelectorAll('.round-frame').length,
          strips: row.querySelectorAll('.round-seek').length,
          badge: Boolean(row.querySelector('.play.video')),
        };
      });
      check('a file that cannot be decoded retires its wait and its controls',
        broken.preparing === false && broken.busy === null && broken.stop === false &&
        broken.frames === 0 && broken.strips === 0 && broken.badge === true, JSON.stringify(broken));
      badClip = false;

      check(`no page errors (${lang})`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
