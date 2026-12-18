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
//   node test/ui/audio-scrub.js http://127.0.0.1:8901/#peer=user:1
//
// Takes a fixture URL like the other harnesses in this directory.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const VOICE = 413;
const row = (id) => `#messages .msg[data-id="${id}"]`;
const sel = {
  play: `${row(VOICE)} .play.voice`,
  scrub: `${row(VOICE)} .audio-scrub`,
  player: `${row(VOICE)} audio.player`,
  fill: `${row(VOICE)} .audio-scrub .audio-scrub-fill`,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(page, url, lang) {
  if (lang) await page.evaluateOnNewDocument((code) => localStorage.setItem('uno-lang', code), lang);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(sel.play, { timeout: 12000 });
  // A real click on the card, the way a person starts a voice note.
  await page.click(sel.play);
  await page.waitForSelector(sel.scrub, { timeout: 10000 });
  await page.waitForFunction((s) => {
    const p = document.querySelector(s);
    return p && Number.isFinite(p.duration) && p.duration > 0;
  }, { timeout: 12000 }, sel.player);
  // The fixture clip is a couple of seconds long, which clamps every keyboard
  // step to the end. Thirty seconds of silence is swapped in so the five and
  // ten second steps can be pinned instead of guessed. Only the media source
  // changes; the scrubber under test reads the element either way.
  await page.evaluate((s) => {
    const rate = 8000, seconds = 30, samples = rate * seconds;
    const buf = new ArrayBuffer(44 + samples);
    const view = new DataView(buf);
    const put = (o, text) => { for (let i = 0; i < text.length; i++) view.setUint8(o + i, text.charCodeAt(i)); };
    put(0, 'RIFF');
    view.setUint32(4, 36 + samples, true);
    put(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    put(36, 'data');
    view.setUint32(40, samples, true);
    for (let i = 0; i < samples; i++) view.setUint8(44 + i, 128);
    const player = document.querySelector(s);
    player.src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    player.load();
  }, sel.player);
  await page.waitForFunction((s) => {
    const p = document.querySelector(s);
    return p && Math.round(p.duration) === 30;
  }, { timeout: 12000 }, sel.player);
  await sleep(300);
}

const state = (page) => page.evaluate((s) => {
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
}, sel);

(async () => {
  const url = process.argv[2];
  if (!url) throw new Error('pass the fixture URL, e.g. node test/ui/audio-scrub.js http://127.0.0.1:8901/#peer=user:1');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [];
      const plays = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('request', (req) => { if (/\/api\/play|clip\.mp4/.test(req.url())) plays.push(req.url()); });
      await open(page, url, lang);
      const rtl = lang === 'ar';

      // 1. The control is a real slider beside the player, sized by the audio.
      const first = await state(page);
      check('the waveform becomes a slider next to the player',
        first.role === 'slider' && first.min === '0' && first.max > 0 && !!first.label,
        JSON.stringify({ role: first.role, min: first.min, max: first.max, label: first.label }));
      check('the slider takes its length from the audio element',
        Math.round(first.max) === Math.round(first.duration),
        `max=${first.max} duration=${first.duration}`);
      check('the slider says where it is in words', /\d+:\d\d \/ \d+:\d\d/.test(first.text), first.text);
      // A screen reader hears which note this is: whoever sent it when the
      // sender is on screen, the chat when it is not, and the time when the
      // bubble carries one.
      const header = await page.$eval('#chat-title', (el) => el.textContent.trim());
      check('the slider is named by the note it belongs to, not just "audio"',
        first.label !== 'Seek in the audio' && first.label !== 'التقديم داخل الصوت' &&
        (first.label.includes(header) || /\d{1,2}:\d{2}/.test(first.label)),
        `${first.label} (chat title: ${header})`);
      if (rtl) check('the slider follows the window direction', first.direction === 'rtl', first.direction);
      else check('the slider follows the window direction', first.direction === 'ltr', first.direction);

      // 2. Paused, so a click cannot be confused with playback starting.
      await page.evaluate((s) => document.querySelector(s).pause(), sel.player);
      await sleep(200);
      const before = await state(page);
      const box = await page.evaluate((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }, sel.scrub);

      // Moving over it must change nothing and fetch nothing.
      const requestsBefore = plays.length;
      await page.mouse.move(box.x + box.w * 0.3, box.y + box.h / 2);
      await page.mouse.move(box.x + box.w * 0.7, box.y + box.h / 2);
      await sleep(250);
      const hovered = await state(page);
      check('moving over the slider plays nothing and fetches nothing',
        Math.abs(hovered.current - before.current) < 0.05 && hovered.paused &&
        plays.length === requestsBefore,
        `current ${before.current.toFixed(2)} -> ${hovered.current.toFixed(2)}, paused=${hovered.paused}, requests ${requestsBefore} -> ${plays.length}`);

      // A click sets a position; it does not start playback.
      await page.mouse.click(box.x + box.w * (rtl ? 0.25 : 0.75), box.y + box.h / 2);
      await sleep(300);
      const clicked = await state(page);
      // A click three quarters of the way across means the same position in
      // either direction: near the start in a left-to-right window, near the
      // end in a right-to-left one.
      const expected = before.duration * 0.75;
      check('a click moves the audio to that position',
        Math.abs(clicked.current - expected) < 0.25,
        `current=${clicked.current.toFixed(2)} expected≈${expected.toFixed(2)}`);
      check('a click on the waveform does not start playback', clicked.paused, `paused=${clicked.paused}`);
      check('the fill and the announced position follow the audio',
        Math.abs(clicked.now - clicked.current) <= 1 && parseFloat(clicked.fill) > 0,
        `now=${clicked.now} current=${clicked.current.toFixed(2)} fill=${clicked.fill}`);

      // 2b. The accent sits on the progress edge, which is the side the fill
      //     grows towards - the right in a left-to-right window, the left in a
      //     right-to-left one - not on the fixed end where it would read as the
      //     wrong position.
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
      }, sel);
      const fraction = clicked.current / clicked.duration;
      const progressX = rtl
        ? edge.trackRight - edge.trackWidth * fraction
        : edge.trackLeft + edge.trackWidth * fraction;
      check('the accent sits on the progress edge, not the fixed end',
        rtl
          ? Math.abs(edge.fillLeft - progressX) < 4 && edge.borderLeft === '2px' && edge.borderRight === '0px'
          : Math.abs(edge.fillRight - progressX) < 4 && edge.borderRight === '2px' && edge.borderLeft === '0px',
        JSON.stringify(edge));

      // 3. Keyboard seeking, in the direction the window reads.
      await page.focus(sel.scrub);
      await page.keyboard.press('Home');
      await sleep(200);
      const home = await state(page);
      check('Home takes the audio back to the start', home.current < 0.2 && home.paused,
        `current=${home.current.toFixed(2)} paused=${home.paused}`);
      await page.keyboard.press('End');
      await sleep(250);
      const end = await state(page);
      check('End takes the audio to its end', Math.abs(end.current - end.duration) < 0.2,
        `current=${end.current.toFixed(2)} duration=${end.duration}`);
      await page.keyboard.press('Home');
      await sleep(150);
      // In a right-to-left window the forward key is the left arrow. On a
      // thirty second clip each step can be pinned instead of clamped.
      const forwardKey = rtl ? 'ArrowLeft' : 'ArrowRight';
      const backKey = rtl ? 'ArrowRight' : 'ArrowLeft';
      await page.keyboard.press(forwardKey);
      await sleep(200);
      const step1 = await state(page);
      check(rtl ? 'the left arrow moves forward five seconds in a right-to-left window'
        : 'the right arrow moves forward five seconds in a left-to-right window',
      Math.abs(step1.current - 5) < 0.4 && step1.paused, `current=${step1.current.toFixed(2)}`);
      await page.keyboard.press(forwardKey);
      await sleep(200);
      const step2 = await state(page);
      check('a second press moves another five seconds', Math.abs(step2.current - 10) < 0.4,
        `current=${step2.current.toFixed(2)}`);
      await page.keyboard.press('PageUp');
      await sleep(200);
      const pageUp = await state(page);
      check('PageUp moves ten seconds', Math.abs(pageUp.current - 20) < 0.4, `current=${pageUp.current.toFixed(2)}`);
      await page.keyboard.press('PageDown');
      await sleep(200);
      const pageDown = await state(page);
      check('PageDown moves ten seconds back', Math.abs(pageDown.current - 10) < 0.4,
        `current=${pageDown.current.toFixed(2)}`);
      await page.keyboard.press(backKey);
      await sleep(200);
      const back = await state(page);
      check('the opposite arrow moves back five seconds', Math.abs(back.current - 5) < 0.4,
        `current=${back.current.toFixed(2)}`);

      // 4. A cancelled pointer leaves the audio where it actually was.
      const committed = await page.evaluate((s) => document.querySelector(s).currentTime, sel.player);
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, clientX: r.left + r.width * 0.8, clientY: r.top + 4 }));
        el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 11, clientX: r.left + r.width * 0.95, clientY: r.top + 4 }));
        el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 11 }));
      }, sel.scrub);
      await sleep(300);
      const cancelled = await state(page);
      check('a cancelled pointer puts the marker back where the audio is',
        Math.abs(cancelled.current - committed) < 0.2 && Math.abs(cancelled.now - cancelled.current) <= 1,
        `committed=${committed.toFixed(2)} current=${cancelled.current.toFixed(2)} now=${cancelled.now}`);

      check(`no uncaught page errors (${lang})`, errors.length === 0, errors.slice(0, 2).join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  if (bad) process.exitCode = 1;
  assert.equal(bad, 0, `${bad} checks failed`);
})().catch((err) => { console.error(err); process.exit(1); });
