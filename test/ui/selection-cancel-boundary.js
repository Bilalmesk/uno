const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The range a press owns is recorded after the browser applies each move, so a
// single move followed immediately by a cancel still has a record to clear. The
// check counts the clears and compares the boundary: the bubble going inert
// afterwards collapses any selection anyway, and that collapse would look like a
// clear if this only asserted the text was gone.
//
// The cancel is dispatched rather than produced, deliberately and labelled: a
// touch pan cannot produce one after text is selected, so what is under test is
// the handler's decision, not the delivery.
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

    const enterSelect = async () => {
      await (await page.$(row + ' .body')).click({ button: 'right' });
      await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
      await page.click('#message-menu [data-message-menu-action="select"]');
      await page.waitForFunction(() => state.selectMode === true);
    };

    // Counts clears, and remembers the boundary of the range that was cleared.
    const instrument = () => page.evaluate(() => {
      // A boundary is the nodes and offsets, not the text: the same words appear
      // at other places in a bubble, so equal text is not equal range.
      const pathOf = (node) => {
        const path = [];
        for (let n = node; n && n.parentNode; n = n.parentNode) {
          path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
        }
        return path.join('/');
      };
      window.__boundary = (range) => range ? {
        text: range.toString(),
        startPath: pathOf(range.startContainer), startOffset: range.startOffset,
        endPath: pathOf(range.endContainer), endOffset: range.endOffset,
      } : null;
      window.__clears = [];
      const selection = window.getSelection();
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => {
        window.__clears.push(window.__boundary(selection.rangeCount ? selection.getRangeAt(0) : null));
        real();
      };
      window.__pressId = null;
      window.addEventListener('pointerdown', (e) => { if (window.__pressId === null) window.__pressId = e.pointerId; }, true);
    });

    // One move, then a cancel in the same turn: the case a one-move-stale record
    // cannot clear.
    await enterSelect();
    await instrument();
    const box = await (await page.$(row + ' .body')).boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, y, { steps: 1 });
    const painted = await page.evaluate(() => window.__boundary(window.getSelection().getRangeAt(0)));
    assert.ok(painted.text.length > 0, 'the single move painted a range');
    const cancelled = await page.evaluate(async () => {
      const id = window.__pressId;
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, isPrimary: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      return { clears: window.__clears, textNow: window.getSelection()?.toString() || '', selectMode: state.selectMode };
    });
    await page.mouse.up();
    assert.equal(cancelled.clears.length, 1, 'one move then cancel clears the range it painted: ' + JSON.stringify(cancelled.clears));
    assert.deepEqual(cancelled.clears[0], painted,
      'and it clears exactly that boundary - nodes and offsets - not just the same words');
    assert.equal(cancelled.textNow, '', 'nothing of it is left on screen');
    assert.equal(cancelled.selectMode, true, 'while the whole-message selection is still on');

    // A stale pointerup from a different pointer is not this press ending, so it
    // neither commits nor clears. The mode is still on from the cancel, so it is
    // ended first rather than entered twice.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => state.selectMode === false);
    await enterSelect();
    await instrument();
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, y, { steps: 1 });
    const stale = await page.evaluate(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9999, isPrimary: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      return { clears: window.__clears.length, text: window.getSelection()?.toString() || '', selectMode: state.selectMode };
    });
    assert.equal(stale.clears, 0, 'a stale pointerup clears nothing');
    assert.ok(stale.text.length > 0, 'and the press still owns its range');
    assert.equal(stale.selectMode, true, 'and the mode is unchanged');

    // The real release then commits the narrowing: the range the person made is
    // the selection they asked for, so it stays and nothing is cleared.
    await page.mouse.up();
    const released = await page.evaluate(() => ({
      clears: window.__clears.length, text: window.getSelection()?.toString() || '',
      selectMode: state.selectMode,
    }));
    assert.equal(released.clears, 0, 'a release that narrows clears nothing: ' + JSON.stringify(released));
    assert.ok(released.text.length > 0, 'and keeps the range the person made');
    assert.equal(released.selectMode, false, 'with the whole-message mode ended');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection cancel boundary: one move then cancel clears the painted range, a stale release does not, and the real release settles once.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
