// A reader moving up through a long chat should find the next page already
// there. The trigger is a distance from the top of the history, not the edge:
// three screens is what Telegram Desktop uses (history_widget.cpp, the
// kPreloadHeightsCount constant beside preloadHistoryByScroll), and at a
// round trip per page an edge trigger means a stall every page on a slow link.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    const olderPages = [];
    page.on('request', (req) => {
      let url;
      try { url = new URL(req.url()); } catch { return; }
      if (url.pathname === '/api/messages' && url.searchParams.has('before') &&
          !url.searchParams.has('cached')) {
        olderPages.push(Number(url.searchParams.get('before')));
      }
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    // Enough history that three screens of scroll still leave room above the
    // reader: a 50-message chat is shorter than the distance being measured.
    const ready = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      const deadline = performance.now() + 15000;
      while (performance.now() < deadline && state.messages.length < 200) {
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
    assert.ok(ready >= 200, `the fixture served enough history to measure (${ready} messages)`);

    const requestsBefore = olderPages.length;
    const result = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      const before = state.messages.length;
      // A screen and a half above the top of the history: a reader scrolling
      // normally is here long before the history runs out, and it is nowhere
      // near the edge the old trigger used.
      const distance = Math.round(box.clientHeight * 1.5);
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      box.scrollTop = distance;
      box.dispatchEvent(new Event('scroll'));
      const deadline = performance.now() + 8000;
      while (performance.now() < deadline && state.messages.length === before) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      const ids = state.messages.map((m) => m.msg_id);
      return {
        grew: state.messages.length > before,
        count: state.messages.length,
        distance,
        top: Math.round(box.scrollTop),
        ordered: ids.every((id, i) => i === 0 || ids[i - 1] < id),
        unique: new Set(ids).size === ids.length,
      };
    });

    assert.ok(result.top > 160, 'the reader was never at the edge');
    assert.equal(result.grew, true,
      `a page was fetched while the reader had ${result.distance}px of history above the viewport`);
    assert.ok(olderPages.length > requestsBefore, 'the page came from the core, not from memory');
    assert.equal(result.ordered, true, 'the prepended page keeps message order');
    assert.equal(result.unique, true, 'the prepended page brings no duplicate');
    const fetched = olderPages.length - requestsBefore;
    // The case that catches a trigger gated on a gesture it cannot see. A scroll
    // with no wheel, key or pointer event in front of it - a programmatic jump,
    // a scrollbar drag that fires none, a caller that sets scrollTop - still has
    // to ask for the older page, because at the edge there is nothing left to
    // read. The distance fetch above may wait for the reader; this one may not.
    olderPages.length = 0;
    const bare = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      const had = state.messages.length;
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && state.messages.length === had) {
        await new Promise((r) => setTimeout(r, 25));
      }
      return state.messages.length > had;
    });
    assert.ok(bare, 'a scroll with no gesture in front of it fetched nothing');
    assert.ok(olderPages.length > 0 && olderPages.every((b) => b > 0),
      `a scroll with no gesture asked before=${olderPages.join(',') || 'nothing'}`);
    console.log(`bare scroll: asked before=${olderPages.join(',')}`);
    console.log(`prefetch: ${result.count} messages, fetched ${fetched} page(s) at ${result.top}px from the top`);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAILED: node test/ui/chat-prefetch.js', err);
  process.exit(1);
});
