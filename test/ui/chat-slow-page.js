// What a person sees while a page is in flight on a slow link.
//
// The core here answers the live history page after 800ms, which is a bad
// network rather than a broken one. A reader scrolling up through a long chat
// must keep reading: the rows already on screen stay, and the list does not park
// them at the top of the history with nothing to read while a page is coming.
// The cached read is never held, so this measures paging, not opening.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const SLOW_MS = 800;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const setDelay = (ms) => page.evaluate(async (value) => {
      await fetch('/test/messages-delay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms: value }),
      });
    }, ms);

    // Enough history that the reader has somewhere to walk, loaded at full
    // speed: the slow link is the case being measured, not the setup.
    const ready = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      const deadline = performance.now() + 20000;
      while (performance.now() < deadline && state.messages.length < 300) {
        const before = state.messages.length;
        box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
        box.scrollTop = 0;
        box.dispatchEvent(new Event('scroll'));
        while (performance.now() < deadline && state.messages.length === before) {
          await new Promise((r) => requestAnimationFrame(r));
        }
      }
      return state.messages.length;
    });
    assert.ok(ready >= 300, `the fixture served enough history to walk through (${ready} messages)`);

    await setDelay(SLOW_MS);

    // The wheel has to be real. main gates its prefetch lead on a trusted
    // gesture, and a synthetic WheelEvent is not one - a harness that fakes it
    // measures the 160px fallback and calls it the app's behaviour.
    await page.evaluate(() => {
      window.__frames = [];
      window.__startCount = state.messages.length;
      window.__sampling = true;
      const box = document.querySelector('#messages');
      const tick = () => {
        if (!window.__sampling) return;
        const pane = box.getBoundingClientRect();
        const visible = [...box.querySelectorAll('.msg')].some((row) => {
          const r = row.getBoundingClientRect();
          return r.bottom > pane.top && r.top < pane.bottom;
        });
        window.__frames.push({ t: performance.now(), top: Math.round(box.scrollTop), visible,
          hasMore: state.hasMore, count: state.messages.length });
        requestAnimationFrame(tick);
      };
      box.scrollTop = Math.round(box.clientHeight * 3.5);
      requestAnimationFrame(tick);
    });
    const box = await page.evaluate(() => {
      const r = document.querySelector('#messages').getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    });
    const startCount = await page.evaluate(() => state.messages.length);
    await page.mouse.move(box.x, box.y);
    for (let i = 0; i < 360; i++) {
      await page.mouse.wheel({ deltaY: -12 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    const walk = await page.evaluate(() => {
      window.__sampling = false;
      const frames = window.__frames;
      let stall = 0;
      let blank = 0;
      for (let i = 1; i < frames.length; i++) {
        const delta = frames[i].t - frames[i - 1].t;
        if (!frames[i].visible) blank += delta;
        if (frames[i].hasMore && frames[i].top <= 0) stall += delta;
      }
      return { stallMs: Math.round(stall), blankMs: Math.round(blank),
        grew: (frames.length ? frames[frames.length - 1].count : 0) - (window.__startCount || 0),
        count: frames.length ? frames[frames.length - 1].count : 0,
        endedAt: frames.length ? frames[frames.length - 1].top : -1,
        samples: frames.length };
    });
    await page.screenshot({ path: (process.env.SHOT_DIR || '.') + '/slow-page.png' });
    await setDelay(0);

    assert.ok(walk.grew > 0, 'the slow page did arrive while the reader was walking up');
    // A prepend pushes the reader further from the top, which is exactly the
    // shape that can chain: one page arrives, the distance to the top grows,
    // another page is asked for, and a reader who has stopped moving is pulled
    // through their whole history. Sitting still must fetch nothing.
    const rest = await page.evaluate(async () => {
      const start = state.messages.length;
      await new Promise((r) => setTimeout(r, 1200));
      return { grew: state.messages.length - start, top: Math.round(document.querySelector('#messages').scrollTop) };
    });
    assert.equal(rest.grew, 0, `a reader who stopped moving fetched ${rest.grew} more page(s)`);
    assert.equal(walk.blankMs, 0, 'the pane never went blank while history was being fetched');
    assert.ok(walk.stallMs < 300,
      `the reader was parked at the top of the history for ${walk.stallMs}ms on a ${SLOW_MS}ms link`);
    console.log(`slow page: ${walk.count} messages, ${walk.grew} fetched, ${walk.stallMs}ms parked at the top, ${walk.blankMs}ms blank over ${walk.samples} frames`);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAILED: node test/ui/chat-slow-page.js', err);
  process.exit(1);
});
