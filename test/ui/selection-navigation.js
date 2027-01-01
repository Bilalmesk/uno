const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A press that outlives its chat. The navigation here is the app's own - openPeer
// through the real path, which re-renders the list - not a state mutation, so the
// case is about what a repaint does to a held press rather than about a variable
// that was changed underneath one.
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

    await page.evaluate(() => { window.__said = []; const real = window.toast; window.toast = (t, e) => { window.__said.push(String(t)); return real(t, e); }; });
    const box = await (await page.$(row + ' .body')).boundingBox();
    await page.mouse.move(box.x + 6, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + box.height / 2, { steps: 8 });

    // The app's own navigation, while the press is held.
    await page.evaluate(() => openPeer('user:2'));
    await page.waitForFunction(() => state.active === 'user:2');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    await page.mouse.up();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));

    const after = await page.evaluate(() => ({
      active: state.active,
      mode: state.selectMode,
      selected: state.selection.size,
      text: window.getSelection().toString(),
      said: window.__said.slice(),
      inert: [...document.querySelectorAll('#messages .bubble')].filter((b) => b.inert).length,
    }));

    assert.equal(after.active, 'user:2', 'the navigation happened');
    assert.equal(after.mode, false, 'a press that outlived its chat commits no narrowing');
    assert.equal(after.selected, 0, 'and nothing stays selected');
    assert.deepEqual(after.said, [], 'and nothing is said about it');
    assert.equal(after.inert, 0, 'no bubble is left inert after the navigation');
    // The highlight the old press painted is not carried into the new chat: no
    // range survives, so there is nothing left highlighted anywhere.
    assert.equal(after.text, '', 'and no retired highlight survives the navigation');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection navigation: a press that outlived its chat commits nothing and leaves nothing inert.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
