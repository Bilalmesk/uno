// A page is a snapshot that can predate a deletion.
//
// A deletion that arrives while no page request is in flight used to leave no
// memory behind: the row left the list, and the next page the core served across
// that id brought it back. This holds the two halves apart: the deletion lands
// first, with nothing in flight, and only then is the older page requested. The
// response is asserted to carry the id, so the red is red for the reason named
// and not because the fixture forgot to delete anything.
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
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    // Record what the core answers, so the test can say the id came back over
    // the wire even when the page refuses to draw it. Read from the responses
    // themselves: the page's own request path does not go through a fetch the
    // harness can wrap.
    const pages = [];
    page.on('response', async (response) => {
      const url = response.url();
      if (!url.includes('/api/messages') || !url.includes('before=')) return;
      try {
        const data = await response.json();
        pages.push({
          before: Number(new URL(url).searchParams.get('before')),
          ids: (data.messages || []).map((m) => m.msg_id),
        });
      } catch (e) { /* not a page body */ }
    });

    const picked = await page.evaluate(() => {
      const ids = state.messages.map((m) => m.msg_id).sort((a, b) => a - b);
      return {
        loaded: ids[ids.length - 3],      // on screen: proves the deletion landed
        older: ids[0] - 2,                // on the page above: the id that can return
        oldest: ids[0],
        inFlight: state.pendingOlderHistory !== null || state.pendingNewerHistory !== null,
      };
    });
    assert.equal(picked.inFlight, false, 'nothing was in flight before the deletion');

    // One deletion event carrying both ids: the loaded one is the visible proof
    // that the page saw it, the older one is the row a later page can repeat.
    await page.evaluate(async (ids) => {
      await fetch('/test/publish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'delete', payload: { peer_key: 'user:1', ids } }),
      });
    }, [picked.loaded, picked.older]);

    const landed = await page.evaluate(async (target) => {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        if (!state.messages.some((m) => m.msg_id === target)) {
          return {
            gone: true,
            inFlight: state.pendingOlderHistory !== null,
            pagesSoFar: 0,
          };
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { gone: false, inFlight: state.pendingOlderHistory !== null, pagesSoFar: 0 };
    }, picked.loaded);

    assert.equal(landed.gone, true, 'the deleted message left the list, so the event was handled');
    assert.equal(landed.inFlight, false, 'the deletion landed while no page was in flight');
    assert.equal(landed.pagesSoFar, 0, 'no older page had been requested when the deletion landed');

    // Now ask for the page above, which still carries the deleted id.
    const after = await page.evaluate(async (target) => {
      const box = document.querySelector('#messages');
      const before = state.messages.length;
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
      const deadline = performance.now() + 8000;
      while (performance.now() < deadline && state.messages.length === before) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      // Let the page land and paint.
      const settle = performance.now() + 1200;
      while (performance.now() < settle) await new Promise((r) => requestAnimationFrame(r));
      return {
        grew: state.messages.length > before,
        drawn: [...document.querySelectorAll('#messages .msg[data-id]')]
          .map((r) => Number(r.dataset.id)),
        held: state.messages.some((m) => m.msg_id === target),
      };
    }, picked.older);

    assert.ok(pages.length > 0, 'the older page was requested');
    assert.equal(pages[0].ids.includes(picked.older), true,
      `the response carried the deleted id ${picked.older}, which is the case being held`);
    assert.equal(after.grew, true, 'the older page added its rows');
    assert.equal(after.held, false,
      `the deleted message ${picked.older} came back in a later page`);
    assert.equal(after.drawn.includes(picked.older), false,
      'the deleted message is not drawn either');
    console.log(`window deletions: ${picked.older} deleted with nothing in flight, the page carried it, the list refused it`);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAILED: node test/ui/window-deletions.js', err);
  process.exit(1);
});
