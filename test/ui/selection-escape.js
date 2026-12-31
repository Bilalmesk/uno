const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Escape while a selection press is held: the selection ends and the range goes
// with it. The app's own Escape path already ends the selection during a press -
// that is written down here because the next person to touch it will assume
// otherwise - and what this measures is that the highlight does not outlive it,
// and that the release which follows brings neither back.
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

    // The box is read immediately before the press, never stored.
    const box = await (await page.$(row + ' .body')).boundingBox();
    await page.mouse.move(box.x + 6, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + box.height / 2, { steps: 8 });

    // The press has to have registered before the clear can mean anything: the
    // keydown handler returns unless a press is held, so an unregistered press
    // leaves the range painted and would otherwise be reported as a failed
    // clear. This assertion is what makes the next failure say which it is.
    const held = await page.evaluate(() => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      return { inert: bubble.inert, pe: bubble.style.pointerEvents };
    });
    assert.deepEqual(held, { inert: false, pe: 'auto' },
      `the press registered before the key was sent: ${JSON.stringify(held)}`);

    const rangeBefore = await page.evaluate(() => window.getSelection().toString());
    assert.ok(rangeBefore.length > 0, `the drag made a range before Escape: ${JSON.stringify(rangeBefore)}`);

    await page.keyboard.press('Escape');
    // Read synchronously, with no frame in between: a deferred clear would be a
    // race with whatever else paints, so the assertion is what the state is the
    // moment the key has been handled.
    const escaped = await page.evaluate(() => ({ mode: state.selectMode, text: window.getSelection().toString() }));
    await page.mouse.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    const afterRelease = await page.evaluate(() => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      return { mode: state.selectMode, text: window.getSelection().toString(),
        inert: bubble.inert, pe: bubble.style.pointerEvents };
    });

    assert.equal(escaped.mode, false, 'Escape ends the whole-message selection while the press is held');
    assert.equal(escaped.text, '', 'and clears the range in the same turn, not on a later frame');
    assert.equal(afterRelease.mode, false, 'the release does not put the selection back');
    assert.equal(afterRelease.text, '', 'nor the range');
    assert.equal(afterRelease.inert, false, 'the bubble is left interactive');
    assert.equal(afterRelease.pe, '', 'with no pointer events left set');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection escape: a held press ends with Escape, and the range goes with the selection.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
