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

    await page.evaluate(() => { window.__log = []; window.__probeScroll = (v) => { if (window.__log.length < 4000) window.__log.push(v); }; });
    await setDelay(SLOW_MS);

    const walk = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      const before = state.messages.length;
      const frames = [];
      // Start a few screens in, so the reader has history to walk up through
      // rather than beginning at the edge.
      box.scrollTop = Math.round(box.clientHeight * 3.5);
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      let last = performance.now();
      let stall = 0;
      let blank = 0;
      for (let i = 0; i < 360; i++) {
        box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
        box.scrollTop = Math.max(0, box.scrollTop - 12);
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        const delta = now - last;
        last = now;
        // A person is looking at the pane: at least one message row has to be
        // in it while there is history above and a page in flight.
        const pane = box.getBoundingClientRect();
        const visible = [...box.querySelectorAll('.msg')].some((row) => {
          const r = row.getBoundingClientRect();
          return r.bottom > pane.top && r.top < pane.bottom;
        });
        if (!visible) blank += delta;
        // Parked at the top of the history with more to fetch is the wait this
        // harness exists to catch.
        if (state.hasMore && box.scrollTop <= 0) stall += delta;
        frames.push({ t: Math.round(now), top: Math.round(box.scrollTop), visible });
      }
      return {
        stallMs: Math.round(stall),
        blankMs: Math.round(blank),
        grew: state.messages.length - before,
        count: state.messages.length,
        endedAt: Math.round(box.scrollTop),
        samples: frames.length,
      };
    });

    const log = await page.evaluate(() => window.__log.slice(-14));
    console.log('PROBE', JSON.stringify(log));
    await page.screenshot({ path: (process.env.SHOT_DIR || '.') + '/slow-page.png' });
    await setDelay(0);

    assert.ok(walk.grew > 0, 'the slow page did arrive while the reader was walking up');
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
