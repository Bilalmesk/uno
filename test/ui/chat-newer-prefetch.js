// Walking down from an unread landing on a slow link.
//
// A chat opened on its first unread message is inside a window the core bounded
// (a radius around the landing), so there are messages newer than the window
// that the page has to fetch as the reader walks down. On a link with a round
// trip, asking for them at the bottom of the window parks the reader there with
// nothing below. The page is asked for three screens out instead, and the reader
// reaches the newest message without stopping.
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
    // user:2 is the unread fixture: read floor 600, first unread 601, newest 640,
    // and a bounded window of 581..621 around the landing.
    await page.goto(process.argv[2] || 'http://127.0.0.1:8945/#peer=user:2', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const landed = await page.evaluate(() => ({
      ids: state.messages.map((m) => m.msg_id),
      top: Math.round(document.querySelector('#messages').scrollTop),
    }));
    assert.ok(landed.ids.includes(601), 'the chat landed on its first unread message');
    assert.ok(!landed.ids.includes(640), 'the newest message is outside the window, so there is something newer to fetch');

    await page.evaluate(async (ms) => {
      await fetch('/test/messages-delay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms }),
      });
    }, SLOW_MS);

    const walk = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      const newest = () => state.messages.reduce((max, m) => Math.max(max, m.msg_id), 0);
      const before = newest();
      let stall = 0;
      let blank = 0;
      let askedFrom = null;
      let last = performance.now();
      for (let i = 0; i < 300; i++) {
        // A person scrolls with the wheel: the page fetches ahead of a reader,
        // never ahead of its own scroll position.
        box.dispatchEvent(new WheelEvent('wheel', { deltaY: 12, bubbles: true }));
        box.scrollTop = box.scrollTop + 12;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        const delta = now - last;
        last = now;
        const pane = box.getBoundingClientRect();
        const visible = [...box.querySelectorAll('.msg')].some((row) => {
          const r = row.getBoundingClientRect();
          return r.bottom > pane.top && r.top < pane.bottom;
        });
        if (!visible) blank += delta;
        // At the bottom of what is loaded, with a newer page still missing, is
        // the wait this harness exists to catch.
        const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight <= 2;
        if (atEnd && newest() < 640) stall += delta;
        // Where the reader was when the request went out, not when it landed:
        // the point is that they were nowhere near the end of the window.
        if (askedFrom === null && state.loadingNewer) {
          askedFrom = Math.round(box.scrollHeight - box.scrollTop - box.clientHeight);
        }
      }
      return {
        stallMs: Math.round(stall),
        blankMs: Math.round(blank),
        newest: newest(),
        reachedNewest: newest() >= 640,
        askedFrom,
        count: state.messages.length,
      };
    });

    await page.screenshot({ path: (process.env.SHOT_DIR || '.') + '/newer-prefetch.png' });
    await page.evaluate(async () => {
      await fetch('/test/messages-delay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms: 0 }),
      });
    });

    assert.equal(walk.blankMs, 0, 'the pane never went blank while the newer page was being fetched');
    assert.ok(walk.askedFrom !== null, 'the newer page was fetched while the reader was walking down');
    assert.ok(walk.askedFrom > 160,
      `the newer page was asked for while the reader was ${walk.askedFrom}px from the bottom of the window`);
    assert.equal(walk.reachedNewest, true, 'the reader reached the newest message');
    // The bounded window is shorter than the prefetch distance, so there is
    // less room below the landing than three screens. What the distance buys is
    // that the page goes out on the reader's first movement; what is left is at
    // most the one round trip, never a second wait behind it.
    assert.ok(walk.stallMs < SLOW_MS + 100,
      `the reader waited ${walk.stallMs}ms at the end of the window, more than the one ${SLOW_MS}ms round trip`);
    console.log(`newer page: ${walk.count} messages, reached ${walk.newest}, asked for at ${walk.askedFrom}px from the bottom, ${walk.stallMs}ms parked, ${walk.blankMs}ms blank`);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAILED: node test/ui/chat-newer-prefetch.js', err);
  process.exit(1);
});
