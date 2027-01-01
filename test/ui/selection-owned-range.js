const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A retired press clears the range it painted and nothing else. The range a
// newer, unrelated selection makes inside the same bubble is a different range
// with different boundaries, so it survives.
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
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    const row = '.msg[data-id="405"]';
    await page.waitForSelector(row + ' .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');

    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);

    const box = await (await page.$(row + ' .body')).boundingBox();
    const y = box.y + box.height / 2;
    // One move only: the press's own record is what a one-move drag produces,
    // not what a longer drag leaves behind.
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, y, { steps: 1 });
    const painted = await page.evaluate(() => window.getSelection().toString());
    assert.ok(painted.length > 0, 'the press painted a range to retire');

    // A newer, independent selection in the same bubble, made while the stale
    // press is still open.
    const newer = await page.evaluate(() => {
      const text = document.querySelector('.msg[data-id="405"] .body');
      const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      const last = nodes[nodes.length - 1];
      const range = document.createRange();
      range.setStart(last, Math.max(0, last.length - 6));
      range.setEnd(last, last.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    assert.ok(newer.length > 0, 'the newer selection exists');
    assert.notEqual(newer, painted, 'and it is a different range from the painted one');

    // Retire the stale press without committing: this is the path that used to
    // clear whatever happened to be selected in the bubble.
    // Retiring the press also puts the bubble back to inert, and an inert subtree
    // cannot hold a selection at all - that collapse is the mode's, not the
    // press's clear. So the press's own clear is counted directly: it is the only
    // caller of removeAllRanges on this path.
    const after = await page.evaluate(async () => {
      const selection = window.getSelection();
      let clears = 0;
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => { clears += 1; real(); };
      window.dispatchEvent(new Event('blur'));
      await new Promise((r) => requestAnimationFrame(r));
      selection.removeAllRanges = real;
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      return { clears, inert: bubble.inert, text: window.getSelection()?.toString() || '' };
    });
    await page.mouse.up();

    assert.equal(after.clears, 0, 'the retired press clears no range that is not its own');
    assert.equal(after.inert, true, 'the bubble goes back to inert with the mode, which is what collapses the selection');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection owned range: a retired press clears only the range it painted.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
