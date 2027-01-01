const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A cancelled press must not commit a narrowing. The two states are different and
// this harness tests the one that matters: a cancel arriving when the drag has
// already made a range inside the bubble.
//
// The cancel is dispatched rather than produced, and that is deliberate: a touch
// pan does produce a real pointercancel, but the browser takes the gesture before
// any text is selected, so a real one cannot arrive in this state. Event delivery
// is not what is being tested here - the handler's decision is.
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

    // The pointer id the press will store, read from the press itself rather than
    // guessed: a synthetic cancel carrying a different id would be testing nothing.
    await page.evaluate(() => {
      window.__pressId = null;
      window.addEventListener('pointerdown', (e) => { if (window.__pressId === null) window.__pressId = e.pointerId; }, true);
    });

    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);

    const box = await (await page.$(row + ' .body')).boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, y, { steps: 8 });
    await page.mouse.move(box.x + 90, y, { steps: 8 });
    const range = await page.evaluate(() => window.getSelection().toString());
    assert.ok(range.length > 0, `the drag made a real range before the cancel: ${JSON.stringify(range)}`);
    const pressId = await page.evaluate(() => window.__pressId);
    assert.ok(pressId !== null, 'the press was seen');

    const after = await page.evaluate(async (id) => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, isPrimary: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      return {
        selectMode: state.selectMode, inert: bubble.inert, pe: bubble.style.pointerEvents,
        // The range the cancelled drag painted, read immediately: a partial
        // highlight left behind is a selection nobody finished.
        textNow: window.getSelection()?.toString() || '',
        ranges: window.getSelection()?.rangeCount || 0,
      };
    }, pressId);
    await page.mouse.up();
    const afterRelease = await page.evaluate(() => ({
      text: window.getSelection()?.toString() || '',
      ranges: window.getSelection()?.rangeCount || 0,
      selectMode: state.selectMode,
    }));

    assert.equal(after.selectMode, true, 'a cancelled press does not end the whole-message selection');
    assert.equal(after.inert, true, 'and the bubble is put back');
    assert.equal(after.pe, '', 'with the pointer events it set cleared');
    assert.equal(after.textNow, '', 'a cancelled press leaves no partial highlight of its own');
    assert.equal(after.ranges, 0, 'and no range of its own');
    assert.equal(afterRelease.text, '', 'still none after the release');
    assert.equal(afterRelease.ranges, 0, 'and no range after the release either');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection cancel: a cancelled press restores and commits no narrowing.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
