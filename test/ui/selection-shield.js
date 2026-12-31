const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// While a selection press is held, the controls inside the bubble are shielded:
// the pointer, the keyboard and focus. The shield used to be pointer-events only,
// which left Tab and Enter reaching a reaction button under the finger. This
// measures receipt, not appearance - a key handler that ran and did nothing
// visible still ran, and that is what the shield exists to prevent.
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
    await page.waitForSelector(row + ' .bubble button', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');

    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);

    await page.evaluate(() => {
      window.__shield = { focus: 0, keys: 0, targets: [] };
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      for (const el of bubble.querySelectorAll('button, a[href]')) {
        el.addEventListener('focus', () => window.__shield.focus++, true);
        el.addEventListener('keydown', (e) => { window.__shield.keys++; window.__shield.targets.push(e.key); }, true);
      }
    });

    const box = await (await page.$(row + ' .body')).boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, y, { steps: 6 });

    // The property that separates inert from pointer-events alone: a programmatic
    // focus request. On a subtree that is only pointer-events: none it succeeds;
    // on an inert one it is refused. This is what the old shield let through.
    const focusRefused = await page.evaluate(() => {
      const button = document.querySelector('.msg[data-id="405"] .bubble button');
      const before = document.activeElement;
      button.focus();
      return { took: document.activeElement === button, inside: Boolean(document.activeElement?.closest?.('.msg[data-id="405"] .bubble')),
        changed: document.activeElement !== before };
    });
    assert.equal(focusRefused.took, false, 'a control inside the bubble refuses focus while the press is held');
    assert.equal(focusRefused.inside, false, 'and focus is not inside the bubble after asking for it');

    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');

    const seen = await page.evaluate(() => ({
      ...window.__shield,
      focusInside: Boolean(document.activeElement?.closest?.('.msg[data-id="405"] .bubble')),
      inert: [...document.querySelectorAll('.msg[data-id="405"] .bubble button')].every((b) => b.inert),
    }));
    await page.mouse.up();

    assert.equal(seen.focus, 0, 'no control inside the bubble took focus during the press');
    assert.equal(seen.keys, 0, `no control inside the bubble received a key: ${JSON.stringify(seen.targets)}`);
    assert.equal(seen.focusInside, false, 'and focus is not sitting inside the bubble');
    assert.equal(seen.inert, true, 'the controls are inert while the press is held');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection shield: a held press keeps the keyboard and focus out of the bubble.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
