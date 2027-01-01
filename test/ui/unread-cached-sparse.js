const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The cached unread answer can hold the first-unread anchor and the newest rows
// with a hole between them. It is a real window of real messages and it is not a
// verified cursor, so the page may show it and must not advance a read or accept
// a history edge from it - until a live answer proves where the gap is.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    // Opened on a different chat first: the unread jump must be the sparse one,
    // not a live landing that a later open replaces.
    const base = (process.argv[2] || 'http://127.0.0.1:8945/#peer=user:1')
      .replace(/#peer=[^&]*/, '#peer=user:1');
    await page.goto(base, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // Armed before the chat opens, so the very first jump answer is the sparse
    // cached one rather than a live window that a reload then replaces.
    await page.evaluate(async () => {
      await fetch('/test/cached-sparse', { method: 'POST', body: JSON.stringify({ armed: true }) });
    });
    await page.evaluate(() => openPeer('user:2'));
    await page.waitForFunction(() => document.querySelector('.msg[data-id="601"]'));

    const seen = await page.evaluate(() => ({
      ids: [...document.querySelectorAll('.msg[data-id]')].map(n => Number(n.dataset.id)),
      historyAfter: state.historyAfter,
      unresolved: Boolean(unreadJumpView && unreadJumpView.unresolved),
    }));
    assert.ok(seen.ids.includes(601), 'the anchor row is shown: ' + JSON.stringify(seen.ids));
    assert.ok(seen.ids.includes(640), 'and the newest rows with it');
    assert.ok(!seen.ids.includes(610), 'with the hole between them genuinely missing');
    assert.equal(seen.unresolved, true, 'the cached window is held as an unresolved preview');
    assert.equal(seen.historyAfter, 0, 'and no history edge is accepted from it');

    // A small scroll inside the rows on screen is the case Dot named: it is the
    // gesture that used to let the read cursor step across the hole.
    const box = await (await page.$('#messages')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel({ deltaY: 120 });
    await new Promise((r) => setTimeout(r, 900));

    const afterScroll = await page.evaluate(async () => {
      const calls = await (await fetch('/test/cached-sparse-calls', { method: 'POST' })).json();
      return {
        full: calls.full_reads.length, partial: calls.partial_reads.length,
        historyAfter: state.historyAfter,
        unresolved: Boolean(unreadJumpView && unreadJumpView.unresolved),
      };
    });
    assert.equal(afterScroll.full, 0, 'a cached window advances no whole-chat read');
    assert.equal(afterScroll.partial, 0, 'and no partial read across the hole');
    assert.equal(afterScroll.historyAfter, 0, 'and still accepts no edge');
    assert.equal(afterScroll.unresolved, true, 'it stays unresolved while it is unverified');

    // The live answer is what may move them. Disarm, then reload the history the
    // way the page offers: the verified window clears the unresolved state.
    await page.evaluate(async () => {
      await fetch('/test/cached-sparse', { method: 'POST', body: JSON.stringify({ armed: false }) });
      await fetch('/api/history/reload', { method: 'POST', body: JSON.stringify({ peer: 'user:2' }) });
    });
    await page.evaluate(() => openPeer('user:2'));
    await page.waitForFunction(() => document.querySelector('.msg[data-id="610"]'), { timeout: 15000 });
    const recovered = await page.evaluate(async () => {
      const calls = await (await fetch('/test/cached-sparse-calls', { method: 'POST' })).json();
      return { ids: [...document.querySelectorAll('.msg[data-id]')].map(n => Number(n.dataset.id)),
               unresolved: Boolean(unreadJumpView && unreadJumpView.unresolved), full: calls.full_reads.length };
    });
    assert.ok(recovered.ids.includes(610), 'a live answer fills the hole: ' + JSON.stringify(recovered.ids));
    assert.equal(recovered.unresolved, false, 'and the view is no longer an unresolved preview');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Cached sparse unread: the unverified window shows the anchor and the suffix, moves no read, and a live answer fills the hole.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
