// A page is a snapshot that can predate a deletion.
//
// A deletion that arrives while no page request is in flight used to leave no
// memory behind: the row left the list, and the next page the core served across
// that id brought it back. This holds the two halves apart - the deletion lands
// first, with nothing in flight, and only then is the older page requested - and
// it observes the requests from the response stream rather than from a counter
// inside the page, because the page's own request path is not something a
// harness can see from the inside.
//
// The second case is the cap: a window that has deleted more rows than it can
// remember refuses the page rather than merging one it cannot check.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const OLDER_PAGE = /[?&]before=/;
const DELETIONS_MAX = 2048;

async function publish(page, payload) {
  return page.evaluate(async (body) => {
    const response = await fetch('/test/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response.status;
  }, payload);
}

async function openChat(page, url) {
  await page.goto(url, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    // Every older page the core answers, observed where the answer happens. The
    // first case asserts this is still empty when the deletion lands, so the
    // deletion provably arrived before any page request went out; that assertion
    // can fail, and it does when a page is requested first.
    const olderPages = [];
    page.on('response', async (response) => {
      const url = response.url();
      if (!url.includes('/api/messages') || !OLDER_PAGE.test(url)) return;
      try {
        const data = await response.json();
        olderPages.push({
          before: Number(new URL(url).searchParams.get('before')),
          ids: (data.messages || []).map((m) => m.msg_id),
        });
      } catch (e) { /* not a page body */ }
    });

    await openChat(page, process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1');

    const picked = await page.evaluate(() => {
      const ids = state.messages.map((m) => m.msg_id).sort((a, b) => a - b);
      return {
        loaded: ids[ids.length - 3],   // on screen: proves the deletion landed
        older: ids[0] - 2,             // on the page above: the id that can return
        inFlight: state.pendingOlderHistory !== null || state.pendingNewerHistory !== null,
      };
    });
    assert.equal(picked.inFlight, false, 'nothing was in flight before the deletion');
    assert.equal(olderPages.length, 0, 'no older page had been requested before the deletion');

    // One deletion event carrying both ids: the loaded one is the visible proof
    // that the page saw it, the older one is the row a later page can repeat.
    assert.equal(await publish(page, {
      name: 'delete', payload: { peer_key: 'user:1', ids: [picked.loaded, picked.older] },
    }), 200, 'the fixture accepted the deletion');

    const landed = await page.evaluate(async (target) => {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        if (!state.messages.some((m) => m.msg_id === target)) {
          return { gone: true, inFlight: state.pendingOlderHistory !== null };
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { gone: false, inFlight: state.pendingOlderHistory !== null };
    }, picked.loaded);

    assert.equal(landed.gone, true, 'the deleted message left the list, so the event was handled');
    assert.equal(landed.inFlight, false, 'the deletion landed while no page was in flight');
    // Observed from the responses, not counted inside the page: a request that
    // had gone out before the deletion shows up here and fails this line.
    assert.equal(olderPages.length, 0, 'no older page was requested before the deletion landed');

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
      const settle = performance.now() + 1200;
      while (performance.now() < settle) await new Promise((r) => requestAnimationFrame(r));
      return {
        grew: state.messages.length > before,
        drawn: [...document.querySelectorAll('#messages .msg[data-id]')].map((r) => Number(r.dataset.id)),
        held: state.messages.some((m) => m.msg_id === target),
      };
    }, picked.older);

    assert.ok(olderPages.length > 0, 'the older page was requested');
    assert.equal(olderPages[0].ids.includes(picked.older), true,
      `the response carried the deleted id ${picked.older}, which is the case being held`);
    assert.equal(after.grew, true, 'the older page added its rows');
    assert.equal(after.held, false, `the deleted message ${picked.older} came back in a later page`);
    assert.equal(after.drawn.includes(picked.older), false, 'the deleted message is not drawn either');

    // The cap: one window that has deleted more rows than it can remember. From
    // then on a page it cannot check is refused, and the reader is told.
    const over = await browser.newPage();
    await over.setViewport({ width: 1280, height: 800 });
    const overflowPages = [];
    over.on('response', (response) => {
      if (response.url().includes('/api/messages') && OLDER_PAGE.test(response.url())) overflowPages.push(response.url());
    });
    await openChat(over, process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1');
    const flood = Array.from({ length: DELETIONS_MAX + 1 }, (_, i) => i + 1);
    assert.equal(await publish(over, { name: 'delete', payload: { peer_key: 'user:1', ids: flood } }), 200,
      'the fixture accepted the deletion flood');
    const refused = await over.evaluate(async () => {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !state.windowDeletionsOverflow) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      const before = state.messages.length;
      const box = document.querySelector('#messages');
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
      const waited = performance.now() + 3000;
      while (performance.now() < waited) await new Promise((r) => requestAnimationFrame(r));
      return {
        overflowed: state.windowDeletionsOverflow,
        grew: state.messages.length - before,
        notice: document.body.innerText.includes('Use Reload history'),
      };
    });
    assert.equal(refused.overflowed, true, 'the window recorded that it can no longer vouch for a page');
    assert.ok(overflowPages.length > 0, 'the page was still requested, so the refusal is the window\'s, not the harness\'s');
    assert.equal(refused.grew, 0, 'no row from an unvouched page was merged');
    assert.equal(refused.notice, true, 'the reader is told the way out is a reload');

    console.log(`window deletions: ${picked.older} deleted with nothing in flight, the page carried it, the list refused it; and at ${DELETIONS_MAX} the window refused an unvouched page`);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAILED: node test/ui/window-deletions.js', err);
  process.exit(1);
});
